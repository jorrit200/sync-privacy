/**
 * The sync-privacy engine: keeps this device's manifest current and, when the
 * device has a block list, hooks Obsidian Sync so blocked notes are never
 * downloaded and never deleted remotely.
 *
 * Everything Obsidian-specific comes in through `Host`, so the engine runs
 * against the real app and against the test fakes alike.
 */

import { type Entries, entriesFromJSON, entriesToJSON, parse, serialize } from "./manifest.ts";
import { LOCAL_KEYS, type LocalStore, SyncedSettingsStore, migrateLocal, readLocal } from "./settings.ts";
import { carries, normalizeTags, tagsOf, trackedTagsOf, type MetadataLike } from "./tags.ts";

export const MANIFEST_DIR = "sync-privacy";
const PENDING_MAX_MS = 2000;
/** Status listeners are called at most this often. */
const CHANGE_INTERVAL_MS = 500;

// ---- The parts of Obsidian the engine uses ----

interface FileLike {
  path: string;
}
type EventRef = unknown;
interface Evented {
  on(name: string, cb: (...args: never[]) => unknown): EventRef;
  offref(ref: EventRef): void;
}
export interface AppLike extends LocalStore {
  vault: Evented & {
    getMarkdownFiles(): FileLike[];
    getAbstractFileByPath(path: string): FileLike | null;
    create(path: string, data: string): Promise<unknown>;
    modify(file: FileLike, data: string): Promise<void>;
    delete(file: FileLike, force?: boolean): Promise<void>;
    createFolder(path: string): Promise<unknown>;
    adapter: {
      read(path: string): Promise<string>;
      exists(path: string): Promise<boolean>;
      list(path: string): Promise<{ files: string[]; folders: string[] }>;
    };
  };
  metadataCache: Evented & { getFileCache(file: FileLike): MetadataLike | null };
  internalPlugins: { getPluginById(id: string): { enabled: boolean; instance: unknown } | null };
}

/** The Sync internals sync-privacy hooks. Checked at runtime by `checkSync`. */
interface ServerFileLike {
  path: string;
  /** Sync device name of the device that pushed this version. */
  device?: string;
  hash: string;
  folder: boolean;
  deleted: boolean;
}
/** Function members are properties: sync-privacy replaces some and calls the originals with Sync as `this`. */
interface SyncLike {
  deviceName?: string;
  /** Set by Sync once it has loaded its saved state. */
  dataLoaded?: boolean;
  pause: boolean;
  dirty?: boolean;
  filter: {
    filterCache: Record<string, boolean>;
    allowSyncFile: (path: string, folder: boolean) => boolean;
    _allowSyncFile: (path: string, folder: boolean) => boolean;
  };
  serverFiles: Record<string, ServerFileLike>;
  newServerFiles: ServerFileLike[];
  /** `hash` is cleared when the file changes; `synchash` is the content last exchanged with the server. */
  localFiles: Record<string, { hash: string; synchash?: string }>;
  changeFilter: (fn: (filter: unknown) => void) => void;
  setPause: (pause: boolean) => void;
  saveData: () => Promise<void>;
  requestSync: () => Promise<void>;
  _sync: () => Promise<boolean>;
}

export interface Host {
  app: AppLike;
  /** Reads the synced settings file (`data.json`) as stored. */
  loadSettings(): Promise<unknown>;
  /** Writes the whole synced settings file. */
  saveSettings(data: Record<string, unknown>): Promise<void>;
  notify(message: string): void;
  /** Hash of a file's current content, as Sync computes it (SHA-256 hex of its bytes), or null if unreadable. */
  hashFile(path: string): Promise<string | null>;
  /** Delay before writing the manifest after a change. Default 300 ms. */
  debounceMs?: number;
}

export interface Status {
  /** Hooks are installed in Sync. */
  hooked: boolean;
  /** Why hooks aren't installed, if they aren't: Sync internals that are missing or unexpected. */
  problems: string[];
  /** This device's settings come from a newer version of sync-privacy: no hooks, Sync stays paused. */
  localSettingsNewer: boolean;
  /** The synced settings come from a newer version of sync-privacy: they are read, never written. */
  settingsReadOnly: boolean;
  blockList: string[];
  trackedTags: string[];
  /** Notes blocked on this device. */
  blockedCount: number;
  /** Blocked notes that are still present on this device. */
  existingCopies: string[];
  /** Notes written here stay here (FR-18). */
  protectLocal: boolean;
  /** When this device last read or wrote a manifest (ms since epoch), or null. */
  manifestUpdated: number | null;
  manifestPath: string;
}

/** Lists the Sync internals that are missing or not of the expected type. */
export function checkSync(sync: unknown): string[] {
  if (!sync || typeof sync !== "object") return ["sync plugin instance"];
  const problems: string[] = [];
  const field = (o: unknown, k: string): unknown => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined);
  const fn = (o: unknown, k: string, label = k) => typeof field(o, k) !== "function" && problems.push(label);
  const obj = (o: unknown, k: string, label = k) => {
    const v = field(o, k);
    if (typeof v !== "object" || v === null) problems.push(label);
  };
  const filter = field(sync, "filter");
  obj(sync, "filter");
  fn(filter, "_allowSyncFile", "filter._allowSyncFile");
  fn(filter, "allowSyncFile", "filter.allowSyncFile");
  obj(filter, "filterCache", "filter.filterCache");
  if (!Array.isArray(field(sync, "newServerFiles"))) problems.push("newServerFiles");
  obj(sync, "serverFiles");
  obj(sync, "localFiles");
  if (typeof field(sync, "pause") !== "boolean") problems.push("pause");
  for (const k of ["changeFilter", "setPause", "saveData", "requestSync", "_sync"]) fn(sync, k);
  return problems;
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));
const isMarkdown = (path: string) => path.toLowerCase().endsWith(".md");
const isManifest = (path: string) => path.startsWith(MANIFEST_DIR + "/");

export class SyncPrivacy {
  private host: Host;
  private app: AppLike;
  private sync: SyncLike | null = null;
  private debounceMs: number;

  private deviceId = "";
  private settings: SyncedSettingsStore;
  private blockList: string[] = [];
  private userPaused = false;
  private protectLocal = true;
  /** Local storage comes from a newer version: nothing is read from or written to it. */
  private localNewer = false;
  /** The user was told the synced settings are read-only. */
  private toldReadOnly = false;

  /** This device's notes carrying tracked tags: path -> tracked tags. */
  private own = new Map<string, Set<string>>();
  private ownText: string | null = null;
  /** serverFiles entry of the own manifest when it was last written. */
  private ownServerRef: unknown = undefined;
  private manifestDirty = false;
  /** Other devices' manifests (last readable contents): manifest path -> entries. */
  private others = new Map<string, Entries>();
  /** serverFiles entries of manifests last seen, to notice downloads. */
  private seenManifests = new Map<string, unknown>();
  private manifestUpdated: number | null = null;

  /** Notes that newly carry a tracked tag, held back until the own manifest is uploaded. */
  private held = new Set<string>();
  /** Modified markdown files whose metadata hasn't been evaluated yet: path -> since. */
  private pending = new Map<string, number>();
  /** Own tagged notes deleted here, kept unblocked until Sync has pushed the deletion. */
  private releasing = new Set<string>();
  private blocked = new Set<string>();

  private hooked = false;
  private problems: string[] = [];
  private originals: Partial<Pick<SyncLike, "_sync" | "saveData" | "setPause">> & {
    allow?: SyncLike["filter"]["_allowSyncFile"];
  } = {};
  private refs: { source: Evented; ref: EventRef }[] = [];
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private internalPause = false;
  private removing = false;
  private removeAgain = false;
  private listeners = new Set<(status: Status) => void>();
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastNotified = 0;
  private lastStatus = "";

  constructor(host: Host) {
    this.host = host;
    this.app = host.app;
    this.debounceMs = host.debounceMs ?? 300;
    this.settings = new SyncedSettingsStore({ load: () => host.loadSettings(), save: (d) => host.saveSettings(d) });
  }

  get manifestPath(): string {
    return `${MANIFEST_DIR}/${this.deviceId}.md`;
  }

  private get active(): boolean {
    return this.hooked && this.blockList.length > 0;
  }

  // ---- lifecycle ----

  async start(): Promise<void> {
    try {
      await this.startHooks();
    } finally {
      this.changed();
    }
  }

  private async startHooks(): Promise<void> {
    await this.settings.load();
    this.tellReadOnly();
    if (!this.loadLocal()) {
      this.localNewer = true;
      this.host.notify(
        "sync-privacy: this device's settings were saved by a newer version of sync-privacy. " +
          "Tag blocking is not active and Sync stays paused to keep blocked notes safe. Update sync-privacy to resume.",
      );
      const sync = this.app.internalPlugins.getPluginById("sync")?.instance;
      if (sync && typeof (sync as SyncLike).setPause === "function") (sync as SyncLike).setPause(true);
      return;
    }

    const sync = this.app.internalPlugins.getPluginById("sync")?.instance ?? null;
    this.problems = checkSync(sync);
    if (this.problems.length) {
      this.host.notify(
        `sync-privacy: Obsidian Sync doesn't look as expected (${this.problems.join(", ")}). ` +
          (this.blockList.length ? "Sync stays paused to keep blocked notes safe." : "Tag blocking is unavailable."),
      );
      if (this.blockList.length && sync && typeof (sync as SyncLike).setPause === "function") (sync as SyncLike).setPause(true);
      return;
    }
    this.sync = sync as SyncLike;
    // Sync loads its saved state once the layout is ready, overwriting pause and its file lists.
    if (!(await this.syncDataLoaded())) {
      this.problems = ["Sync never finished loading its data"];
      this.host.notify("sync-privacy: Obsidian Sync didn't finish loading; tag blocking is not active.");
      if (this.blockList.length) this.sync.setPause(true);
      this.sync = null;
      return;
    }
    this.installHooks();
    this.registerEvents();

    this.rebuildOwn();
    try {
      this.ownText = await this.app.vault.adapter.read(this.manifestPath);
    } catch {
      this.ownText = null;
    }
    this.scheduleWrite();
    await this.loadOthers();
    this.refilter();

    if (this.active) await this.persistPause();
    this.setPauseInternal(this.userPaused);
    void this.sync.requestSync();
  }

  private async syncDataLoaded(timeoutMs = 60_000): Promise<boolean> {
    const s = this.sync as unknown as { dataLoaded?: unknown };
    const start = Date.now();
    while (s.dataLoaded === false || (s.dataLoaded === undefined && "dataLoaded" in s)) {
      if (Date.now() - start > timeoutMs) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  }

  /** User disabled or uninstalled the plugin: let Sync catch up on everything, then run plainly. */
  async stop(): Promise<void> {
    if (!this.hooked) return this.teardown();
    const sync = this.sync!;
    sync.changeFilter(() => {
      this.blocked = new Set();
      this.held.clear();
      this.pending.clear();
      this.releasing.clear();
      this.hooked = false;
    });
    this.teardown();
    sync.dirty = true;
    await sync.saveData();
    void sync.requestSync();
  }

  /** Any other unload (reload, quit): keep Sync paused while unfiltered. */
  unload(): void {
    if (this.active) this.sync!.pause = true;
    this.hooked = false;
    this.teardown();
  }

  private teardown(): void {
    const sync = this.sync;
    if (sync) {
      const { allow, _sync, saveData, setPause } = this.originals;
      if (allow) sync.filter._allowSyncFile = allow;
      if (_sync) sync._sync = _sync;
      if (saveData) sync.saveData = saveData;
      if (setPause) sync.setPause = setPause;
      sync.filter.filterCache = {};
    }
    this.originals = {};
    for (const { source, ref } of this.refs) source.offref(ref);
    this.refs = [];
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = null;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = null;
    this.hooked = false;
  }

  // ---- settings ----

  async setBlockList(tags: string[]): Promise<void> {
    if (this.localNewer) return;
    const wasActive = this.active;
    this.blockList = normalizeTags(tags);
    this.app.saveLocalStorage(LOCAL_KEYS.blockList, this.blockList);
    this.changed();
    if (!this.hooked) return;
    this.refilter();
    if (this.active !== wasActive) await this.persistPause();
    void this.sync!.requestSync();
  }

  async setProtectLocal(protect: boolean): Promise<void> {
    if (this.localNewer) return;
    this.protectLocal = protect;
    this.app.saveLocalStorage(LOCAL_KEYS.protectLocal, protect);
    this.changed();
    if (!this.hooked) return;
    this.refilter();
    void this.sync!.requestSync();
  }

  async setTrackedTags(tags: string[]): Promise<void> {
    const before = this.settings.settings.trackedTags;
    await this.settings.save({ trackedTags: normalizeTags(tags) });
    this.settingsApplied(before);
  }

  /** The synced settings changed on disk, for example brought by Sync: apply them. */
  async reloadSettings(): Promise<void> {
    const before = this.settings.settings.trackedTags;
    try {
      await this.settings.load();
    } catch (e) {
      // A half-written file; the complete write calls this again.
      console.warn("sync-privacy: could not read the changed settings", e);
      return;
    }
    this.settingsApplied(before);
  }

  /** Applies the synced settings after a load or save, given the tracked tags before it. */
  private settingsApplied(trackedBefore: string[]): void {
    this.changed();
    this.tellReadOnly();
    const tracked = this.settings.settings.trackedTags;
    if (!this.hooked || tracked.join("\n") === trackedBefore.join("\n")) return;
    this.rebuildOwn();
    this.scheduleWrite();
    this.refilter();
  }

  /** Tells the user once when the synced settings become read-only. */
  private tellReadOnly(): void {
    if (!this.settings.readOnly) {
      this.toldReadOnly = false;
      return;
    }
    if (this.toldReadOnly) return;
    this.toldReadOnly = true;
    this.host.notify(
      "sync-privacy: the synced settings were saved by a newer version of sync-privacy. " +
        "They're used as far as this version understands them, but can't be changed here. Update sync-privacy to change them.",
    );
  }

  status(): Status {
    const existingCopies = [...this.blocked].filter((p) => this.app.vault.getAbstractFileByPath(p)).sort();
    return {
      hooked: this.hooked,
      problems: [...this.problems],
      localSettingsNewer: this.localNewer,
      settingsReadOnly: this.settings.readOnly,
      blockList: [...this.blockList],
      trackedTags: [...this.settings.settings.trackedTags],
      blockedCount: this.blocked.size,
      existingCopies,
      protectLocal: this.protectLocal,
      manifestUpdated: this.manifestUpdated,
      manifestPath: this.manifestPath,
    };
  }

  /**
   * Calls `listener` with the new status when it changes, at most once per
   * 500 ms. Returns a function that unsubscribes.
   */
  onChange(listener: (status: Status) => void): () => void {
    if (!this.listeners.size) this.lastStatus = JSON.stringify(this.status());
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size || !this.changeTimer) return;
      clearTimeout(this.changeTimer);
      this.changeTimer = null;
    };
  }

  /** Something the status shows may have changed: tell the listeners if it did. */
  private changed(): void {
    if (!this.listeners.size || this.changeTimer) return;
    const wait = Math.max(0, this.lastNotified + CHANGE_INTERVAL_MS - Date.now());
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      const status = this.status();
      const key = JSON.stringify(status);
      if (key === this.lastStatus) return;
      this.lastStatus = key;
      this.lastNotified = Date.now();
      for (const l of [...this.listeners]) {
        try {
          l(status);
        } catch (e) {
          console.error("sync-privacy: status listener failed", e);
        }
      }
    }, wait);
  }

  /** Deletes local copies of blocked notes. Sync doesn't propagate these deletions. */
  async removeExistingCopies(): Promise<string[]> {
    if (!this.hooked) return [];
    const removed: string[] = [];
    for (const p of this.status().existingCopies) {
      const f = this.app.vault.getAbstractFileByPath(p);
      if (!f || !this.blocked.has(p)) continue;
      await this.app.vault.delete(f, true);
      removed.push(p);
    }
    return removed;
  }

  // ---- local state ----

  /** Reads the per-device settings. False, reading and writing nothing, when they're from a newer version. */
  private loadLocal(): boolean {
    if (!migrateLocal(this.app)) return false;
    const local = readLocal(this.app);
    let id = local.deviceId;
    if (!id) {
      const b = crypto.getRandomValues(new Uint8Array(6));
      id = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
      this.app.saveLocalStorage(LOCAL_KEYS.deviceId, id);
    }
    this.deviceId = id;
    this.blockList = local.blockList;
    this.userPaused = local.userPaused;
    this.protectLocal = local.protectLocal;
    for (const [p, e] of Object.entries(local.manifests)) this.others.set(p, entriesFromJSON(e));
    return true;
  }

  private saveOthers(): void {
    const o: Record<string, unknown> = {};
    for (const [p, e] of this.others) o[p] = entriesToJSON(e);
    this.app.saveLocalStorage(LOCAL_KEYS.manifests, o);
  }

  // ---- Sync hooks ----

  private installHooks(): void {
    const sync = this.sync!;
    const filter = sync.filter;
    const allow = filter._allowSyncFile;
    const _sync = sync._sync;
    const saveData = sync.saveData;
    const setPause = sync.setPause;
    this.originals = { allow, _sync, saveData, setPause };

    filter._allowSyncFile = (path: string, folder: boolean) => {
      if (this.hooked && !isManifest(path)) {
        if (this.blocked.has(path)) return false;
        if ((this.held.has(path) || this.pending.has(path)) && !this.hasPendingDownload(path)) return false;
      }
      return allow.call(filter, path, folder);
    };
    sync._sync = async () => {
      await this.beforeStep();
      const did = await _sync.call(sync);
      const changed = await this.afterStep();
      return did || changed;
    };
    sync.saveData = () => {
      if (!this.active) return saveData.call(sync);
      const p = sync.pause;
      sync.pause = true;
      try {
        return saveData.call(sync);
      } finally {
        sync.pause = p;
      }
    };
    sync.setPause = (pause: boolean) => {
      if (!this.internalPause) {
        this.userPaused = pause;
        this.app.saveLocalStorage(LOCAL_KEYS.userPaused, pause);
      }
      return setPause.call(sync, pause);
    };
    filter.filterCache = {};
    this.hooked = true;
  }

  private setPauseInternal(pause: boolean): void {
    this.internalPause = true;
    try {
      this.sync!.setPause(pause);
    } finally {
      this.internalPause = false;
    }
  }

  /** Writes Sync's state now, so the persisted pause matches whether blocking is active. */
  private async persistPause(): Promise<void> {
    this.sync!.dirty = true;
    await this.sync!.saveData();
  }

  private hasPendingDownload(path: string): boolean {
    return this.sync!.newServerFiles.some((f) => f.path === path);
  }

  private async beforeStep(): Promise<void> {
    const sync = this.sync!;
    // FR-8: manifests first, otherwise in Sync's order.
    const q = sync.newServerFiles;
    if (q.some((f, i) => i > 0 && isManifest(f.path))) {
      const sorted = [...q.filter((f) => isManifest(f.path)), ...q.filter((f) => !isManifest(f.path))];
      q.splice(0, q.length, ...sorted);
    }
    // Held and pending decisions depend on the queue, so never cache them.
    const cache = sync.filter.filterCache;
    for (const p of this.held) delete cache[p];
    for (const p of this.pending.keys()) delete cache[p];
    this.expirePending();
    this.releaseHolds();
  }

  /** Returns true when it changed what Sync should do next. */
  private async afterStep(): Promise<boolean> {
    const sync = this.sync!;
    let changed = false;
    for (const [path, f] of Object.entries(sync.serverFiles)) {
      if (!isManifest(path) || path === this.manifestPath) continue;
      if (this.seenManifests.get(path) === f) continue;
      this.seenManifests.set(path, f);
      changed = (await this.readOther(path)) || changed;
    }
    for (const p of [...this.releasing]) {
      const f = sync.serverFiles[p];
      if (!f || f.deleted) {
        this.releasing.delete(p);
        changed = true;
      }
    }
    const released = this.releaseHolds();
    // Uploads and downloads change which own notes are exempt, so check every step.
    const requeued = changed || !sameSet(this.blocked, this.computeBlocked()) ? this.refilter() : false;
    return requeued || released;
  }

  /** Recomputes the blocked set through changeFilter. Returns true when files were re-queued. */
  private refilter(): boolean {
    if (!this.hooked) return false;
    const sync = this.sync!;
    const before = sync.newServerFiles.length;
    sync.changeFilter(() => {
      this.blocked = this.computeBlocked();
    });
    this.changed();
    void this.removeUnprotected();
    return sync.newServerFiles.length !== before;
  }

  /**
   * Unprotected (FR-18): removes blocked notes present here, but only when their
   * content is on the server. Blocked paths are filtered out, so Sync keeps the
   * deletion local.
   */
  private async removeUnprotected(): Promise<void> {
    if (this.protectLocal || !this.active) return;
    if (this.removing) {
      this.removeAgain = true;
      return;
    }
    this.removing = true;
    try {
      do {
        this.removeAgain = false;
        for (const p of [...this.blocked]) {
          if (this.protectLocal || !this.active) return;
          if (!this.app.vault.getAbstractFileByPath(p) || this.pending.has(p) || this.held.has(p)) continue;
          const hash = await this.host.hashFile(p);
          const f = this.app.vault.getAbstractFileByPath(p);
          // Re-check after the await: a change since then makes the file pending.
          if (!hash || !f || !this.blocked.has(p) || this.pending.has(p) || this.held.has(p)) continue;
          const server = this.sync!.serverFiles[p];
          const synced = this.sync!.localFiles[p]?.synchash;
          if (!((server && !server.deleted && server.hash === hash) || (synced && synced === hash))) continue;
          await this.app.vault.delete(f, true);
        }
      } while (this.removeAgain);
    } finally {
      this.removing = false;
    }
  }

  private computeBlocked(): Set<string> {
    const out = new Set<string>();
    if (!this.blockList.length) return out;
    const matches = (tag: string) => this.blockList.some((b) => carries(tag, b));
    for (const [mpath, entries] of this.others) {
      if (mpath === this.manifestPath) continue;
      for (const [tag, paths] of entries) if (matches(tag)) for (const p of paths) out.add(p);
    }
    // Notes written here sync normally: tagged in this device's own copy, and not
    // on the server yet or last uploaded from here. A tagged copy downloaded from
    // elsewhere (e.g. while the plugin was disabled) stays blocked. Unprotected
    // (FR-18), a note written here is exempt only until the server has its
    // latest version; Sync clears localFiles' hash when a file changes.
    const server = this.sync?.serverFiles ?? {};
    const local = this.sync?.localFiles ?? {};
    const me = this.sync?.deviceName;
    for (const [p, tags] of this.own) {
      if (!out.has(p) || ![...tags].some(matches)) continue;
      const f = server[p];
      const writtenHere = !f || f.deleted || (me && f.device === me);
      if (!writtenHere) continue;
      const uploaded = !!f && !f.deleted && !!local[p]?.hash && local[p].hash === f.hash;
      if (this.protectLocal || !uploaded) out.delete(p);
    }
    for (const p of this.releasing) out.delete(p);
    for (const p of out) if (isManifest(p)) out.delete(p);
    return out;
  }

  // ---- other devices' manifests ----

  private async loadOthers(): Promise<void> {
    const a = this.app.vault.adapter;
    let files: string[] = [];
    try {
      if (await a.exists(MANIFEST_DIR)) files = (await a.list(MANIFEST_DIR)).files;
    } catch {
      files = [];
    }
    for (const p of files) if (p !== this.manifestPath && isMarkdown(p)) await this.readOther(p);
    for (const [p, f] of Object.entries(this.sync!.serverFiles)) if (isManifest(p)) this.seenManifests.set(p, f);
  }

  /** Reads one other device's manifest from disk. Returns true when its entries changed. */
  private async readOther(path: string): Promise<boolean> {
    if (path === this.manifestPath || !isMarkdown(path)) return false;
    let text: string | null = null;
    try {
      if (await this.app.vault.adapter.exists(path)) text = await this.app.vault.adapter.read(path);
    } catch {
      text = null;
    }
    const server = this.sync!.serverFiles[path];
    if (text === null) {
      // Gone locally and remotely: a retired device. Gone only locally: keep it.
      if ((!server || server.deleted) && this.others.delete(path)) {
        this.saveOthers();
        return true;
      }
      return false;
    }
    const entries = parse(text);
    if (!entries) return false; // FR-5: keep the last readable contents
    const prev: Entries = this.others.get(path) ?? new Map<string, Set<string>>();
    const before = JSON.stringify(entriesToJSON(prev));
    this.others.set(path, entries);
    this.manifestUpdated = Date.now();
    this.changed();
    if (JSON.stringify(entriesToJSON(entries)) === before) return false;
    this.saveOthers();
    return true;
  }

  // ---- this device's manifest ----

  private registerEvents(): void {
    const { vault, metadataCache } = this.app;
    const on = (source: Evented, name: string, cb: (...args: never[]) => unknown) =>
      this.refs.push({ source, ref: source.on(name, cb) });
    const touched = (f: FileLike) => {
      this.changed();
      if (isManifest(f.path)) return this.onManifestTouched(f.path);
      if (!isMarkdown(f.path)) return;
      this.pending.set(f.path, Date.now());
      delete this.sync!.filter.filterCache[f.path];
      const t = setTimeout(() => {
        this.timers.delete(t);
        this.expirePending();
      }, PENDING_MAX_MS + 10);
      this.timers.add(t);
    };
    on(vault, "create", touched);
    on(vault, "modify", touched);
    on(vault, "delete", (f: FileLike) => {
      this.changed();
      if (isManifest(f.path)) return this.onManifestTouched(f.path);
      this.pending.delete(f.path);
      this.forget(f.path);
    });
    on(vault, "rename", (f: FileLike, oldPath: string) => {
      this.changed();
      this.pending.delete(oldPath);
      const tags = this.own.get(oldPath);
      this.forget(oldPath);
      if (isMarkdown(f.path) && !isManifest(f.path) && tags && !this.app.metadataCache.getFileCache(f)) {
        // The cache may not have moved yet; a rename doesn't change the content, so carry the tags over.
        this.own.set(f.path, new Set(tags));
        this.hold(f.path);
        this.scheduleWrite();
        this.refilter();
      } else this.evaluate(f);
    });
    on(metadataCache, "changed", (f: FileLike) => this.evaluate(f));
  }

  private onManifestTouched(path: string): void {
    if (path === this.manifestPath) {
      // Someone else wrote our manifest (or it was deleted): rewrite it from our state.
      void this.app.vault.adapter
        .read(path)
        .catch(() => null)
        .then((t) => {
          if (t !== this.expectedOwnText()) {
            this.ownText = t;
            this.scheduleWrite();
          }
        });
      return;
    }
    void this.readOther(path).then((changed) => changed && this.refilter() && void this.sync?.requestSync());
  }

  private rebuildOwn(): void {
    const tracked = this.settings.settings.trackedTags;
    const next = new Map<string, Set<string>>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (isManifest(f.path)) continue;
      const cache = this.app.metadataCache.getFileCache(f);
      const tags = cache ? trackedTagsOf(tagsOf(cache), tracked) : [...(this.own.get(f.path) ?? [])].filter((t) => tracked.includes(t));
      if (tags.length) next.set(f.path, new Set(tags));
    }
    const prevText = this.ownText ? parse(this.ownText) : null;
    for (const [p, tags] of next) {
      const listed = new Set<string>();
      if (prevText) for (const [t, paths] of prevText) if (paths.has(p)) listed.add(t);
      const prev = this.hooked && this.own.size ? this.own.get(p) : listed.size ? listed : this.own.get(p);
      if ([...tags].some((t) => !prev?.has(t))) this.hold(p);
    }
    this.own = next;
  }

  /** Re-reads one note's tracked tags from the metadata cache. */
  private evaluate(f: FileLike): void {
    if (!this.hooked || isManifest(f.path) || !isMarkdown(f.path)) return;
    const wasPending = this.pending.delete(f.path);
    const cache = this.app.metadataCache.getFileCache(f);
    if (!cache) return; // no evidence: keep the previous entry
    const tags = trackedTagsOf(tagsOf(cache), this.settings.settings.trackedTags);
    const prev = this.own.get(f.path);
    const same = (prev?.size ?? 0) === tags.length && tags.every((t) => prev!.has(t));
    if (wasPending) delete this.sync!.filter.filterCache[f.path];
    if (same) return;
    if (tags.some((t) => !prev?.has(t))) this.hold(f.path);
    if (tags.length) this.own.set(f.path, new Set(tags));
    else this.own.delete(f.path);
    this.scheduleWrite();
    this.refilter();
  }

  /** A note left this path (deleted or renamed away). */
  private forget(path: string): void {
    const tags = this.own.get(path);
    if (!tags) return;
    this.own.delete(path);
    this.held.delete(path);
    // A note written here that is deleted here stays allowed until Sync has pushed the
    // deletion. A blocked copy is never released: Sync doesn't push its deletion.
    const exempt = !this.blocked.has(path);
    if (exempt && this.blockList.length && [...tags].some((t) => this.blockList.some((b) => carries(t, b)))) this.releasing.add(path);
    this.scheduleWrite();
    this.refilter();
  }

  private hold(path: string): void {
    this.held.add(path);
    this.manifestDirty = true;
    if (this.sync) delete this.sync.filter.filterCache[path];
  }

  private expirePending(): void {
    const now = Date.now();
    for (const [p, since] of this.pending) {
      if (now - since < PENDING_MAX_MS) continue;
      const f = this.app.vault.getAbstractFileByPath(p);
      if (f) this.evaluate(f);
      this.pending.delete(p);
      if (this.sync) delete this.sync.filter.filterCache[p];
    }
  }

  /** Releases holds once Sync has uploaded the manifest that lists them. */
  private releaseHolds(): boolean {
    if (!this.held.size || this.manifestDirty || this.writeTimer) return false;
    const sync = this.sync!;
    const m = this.manifestPath;
    const server = sync.serverFiles[m];
    const local = sync.localFiles[m];
    if (!server || server.deleted || server === this.ownServerRef || !local?.hash || local.hash !== server.hash) return false;
    // Holds only ever kept local changes back, so nothing needs re-queueing.
    for (const p of this.held) delete sync.filter.filterCache[p];
    this.held.clear();
    return true;
  }

  private expectedOwnText(): string {
    const byTag: Entries = new Map();
    for (const [p, tags] of this.own)
      for (const t of tags) {
        if (!byTag.has(t)) byTag.set(t, new Set());
        byTag.get(t)!.add(p);
      }
    return serialize(byTag, this.sync?.deviceName || this.deviceId);
  }

  private scheduleWrite(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.manifestDirty = true;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      void this.writeOwn();
    }, this.debounceMs);
  }

  private async writeOwn(): Promise<void> {
    if (!this.hooked) return;
    const text = this.expectedOwnText();
    const path = this.manifestPath;
    const vault = this.app.vault;
    if (text !== this.ownText) {
      if (!(await vault.adapter.exists(MANIFEST_DIR))) await vault.createFolder(MANIFEST_DIR).catch(() => {});
      this.ownServerRef = this.sync!.serverFiles[path];
      this.ownText = text;
      const f = vault.getAbstractFileByPath(path);
      if (f) await vault.modify(f, text);
      else await vault.create(path, text);
      this.manifestUpdated = Date.now();
      this.changed();
    }
    if (!this.writeTimer) this.manifestDirty = false;
    void this.sync?.requestSync();
  }
}
