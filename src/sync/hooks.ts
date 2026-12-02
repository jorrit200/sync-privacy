/**
 * The one place sync-privacy hooks Obsidian Sync. Features register with
 * `SyncHooks` and never patch Sync themselves:
 *
 * - `allow(path, folder)`: `false` keeps a path out of Sync, `undefined` has
 *   no opinion. Any `false` wins; otherwise Sync's own filter decides.
 * - `beforeStep()` and `afterStep()` run around every Sync step. The step is
 *   run again when Sync's step or any `afterStep` returns true.
 * - `needsFailClosed()`: Sync must stay paused when the plugin isn't running.
 * - `release()`: the plugin is being disabled; drop everything blocked.
 *
 * Every filter change goes through `refilter`, which runs it inside Sync's
 * `changeFilter`, so newly allowed remote files are queued for download
 * instead of being deleted remotely.
 *
 * The patches are installed with `around`, so they stack with other plugins'
 * patches of the same methods and come off cleanly in any order.
 *
 * The version guard (FR-20): on an Obsidian version that is neither verified
 * nor accepted on this device, Sync stays paused while a feature needs
 * fail-closed, even when the user resumes it through Sync itself.
 */

import { LOCAL_KEYS, type LocalStore } from "../settings.ts";
import { around } from "./around.ts";

export interface ServerFileLike {
  path: string;
  /** Sync device name of the device that pushed this version. */
  device?: string;
  hash: string;
  folder: boolean;
  deleted: boolean;
}

/** The Sync internals sync-privacy hooks or reads. Checked at runtime by `checkSync`. */
export interface SyncLike {
  deviceName?: string;
  /** Set by Sync once it has loaded its saved state. */
  dataLoaded?: boolean;
  pause: boolean;
  dirty?: boolean;
  filter: {
    filterCache: Record<string, boolean>;
    allowSyncFile(path: string, folder: boolean): boolean;
    _allowSyncFile(path: string, folder: boolean): boolean;
  };
  serverFiles: Record<string, ServerFileLike>;
  newServerFiles: ServerFileLike[];
  /** `hash` is cleared when the file changes; `synchash` is the content last exchanged with the server. */
  localFiles: Record<string, { hash: string; synchash?: string }>;
  changeFilter(fn: (filter: unknown) => void): void;
  setPause(pause: boolean): void;
  saveData(): Promise<void>;
  requestSync(): Promise<void>;
  _sync(): Promise<boolean>;
}

/**
 * Obsidian versions whose Sync behaviour sync-privacy was verified on. The
 * shape check can't see changes in behaviour, such as the order of a step or
 * which deletions Sync pushes, so other versions need the user's consent.
 */
export const VERIFIED_OBSIDIAN: readonly string[] = ["1.15.1"];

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

/** What a feature plugs into the hooks. Every part is optional. */
export interface SyncFeature {
  /** `false` keeps the path out of Sync; `undefined` leaves the decision to others. */
  allow?(path: string, folder: boolean): boolean | undefined;
  /** Runs before every Sync step. */
  beforeStep?(): void | Promise<void>;
  /** Runs after every Sync step. True asks Sync for another step. */
  afterStep?(): boolean | Promise<boolean>;
  /** Sync must stay paused without the plugin: its saved state says paused while hooked. */
  needsFailClosed?(): boolean;
  /** The plugin is being disabled: drop everything blocked. Runs inside `changeFilter`. */
  release?(): void;
}

/** The parts of Obsidian's app the hooks use. */
export interface HooksApp extends LocalStore {
  internalPlugins: { getPluginById(id: string): { enabled: boolean; instance: unknown } | null };
}

/** Why `attach` failed: Sync's internals look unexpected, or Sync never loaded its saved state. */
export type AttachFailure = "unexpected" | "not loaded";

export class SyncHooks {
  /** Sync, once found with the expected shape. */
  sync: SyncLike | null = null;
  /** The patches are installed and active. */
  hooked = false;
  /** Sync internals that are missing or unexpected, or why Sync couldn't be hooked. */
  problems: string[] = [];
  /** The running Obsidian version. */
  readonly appVersion: string;
  /** Obsidian versions the user accepted on this device. */
  acceptedVersions: string[] = [];
  /** Called when the user tries to resume Sync while the version guard holds it. */
  onResumeRefused: (() => void) | null = null;

  private app: HooksApp;
  private features: SyncFeature[] = [];
  /** The features with an `allow`, walked on every path Sync checks. */
  private filters: SyncFeature[] = [];
  private userPaused = false;
  private internalPause = false;
  private unpatch: (() => void) | null = null;

  constructor(app: HooksApp, appVersion: string) {
    this.app = app;
    this.appVersion = appVersion;
  }

  add(feature: SyncFeature): void {
    this.features.push(feature);
    if (feature.allow) this.filters.push(feature);
  }

  /** Some feature needs Sync paused without the plugin, hooked or not. */
  get wantsFailClosed(): boolean {
    return this.features.some((f) => f.needsFailClosed?.() === true);
  }

  /** Hooked, and some feature needs Sync paused without the plugin. */
  get failClosed(): boolean {
    return this.hooked && this.wantsFailClosed;
  }

  /** The running Obsidian version is one sync-privacy was verified on. */
  get versionVerified(): boolean {
    return VERIFIED_OBSIDIAN.includes(this.appVersion);
  }

  /** The user accepted the running Obsidian version on this device. */
  get versionAccepted(): boolean {
    return this.acceptedVersions.includes(this.appVersion);
  }

  /** The version guard keeps Sync paused: hooked, an unverified and unaccepted version, and a feature needs fail-closed. */
  get versionHold(): boolean {
    return this.hooked && !this.versionVerified && !this.versionAccepted && this.wantsFailClosed;
  }

  /** Pauses Sync without hooking it, when the plugin can't run safely. */
  pauseUnhooked(): void {
    const sync = this.app.internalPlugins.getPluginById("sync")?.instance;
    if (sync && typeof (sync as SyncLike).setPause === "function") (sync as SyncLike).setPause(true);
  }

  /**
   * Finds Sync, checks its shape and waits until it has loaded its saved
   * state. On failure, `problems` says why, and Sync is paused if a feature
   * needs fail-closed.
   */
  async attach(timeoutMs = 60_000): Promise<AttachFailure | null> {
    const sync = this.app.internalPlugins.getPluginById("sync")?.instance ?? null;
    this.problems = checkSync(sync);
    if (this.problems.length) {
      if (this.wantsFailClosed && sync && typeof (sync as SyncLike).setPause === "function") (sync as SyncLike).setPause(true);
      return "unexpected";
    }
    this.sync = sync as SyncLike;
    // Sync loads its saved state once the layout is ready, overwriting pause and its file lists.
    if (!(await this.dataLoaded(timeoutMs))) {
      this.problems = ["Sync never finished loading its data"];
      if (this.wantsFailClosed) this.sync.setPause(true);
      this.sync = null;
      return "not loaded";
    }
    return null;
  }

  private async dataLoaded(timeoutMs: number): Promise<boolean> {
    const s = this.sync as unknown as { dataLoaded?: unknown };
    const start = Date.now();
    while (s.dataLoaded === false || (s.dataLoaded === undefined && "dataLoaded" in s)) {
      if (Date.now() - start > timeoutMs) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  }

  /** Installs the patches. `userPaused` is the user's own pause choice, applied by `resume`. */
  install(userPaused: boolean): void {
    const sync = this.sync!;
    const filter = sync.filter;
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the wrappers get Sync as `this`
    const hooks = this;
    const filters = this.filters;
    this.userPaused = userPaused;

    const unfilter = around(filter, {
      _allowSyncFile: (old) =>
        function (this: unknown, path: string, folder: boolean) {
          if (hooks.hooked) for (let i = 0; i < filters.length; i++) if (filters[i].allow!(path, folder) === false) return false;
          return old.call(this, path, folder);
        },
    });
    const unsync = around(sync, {
      _sync: (old) =>
        async function (this: SyncLike) {
          await hooks.beforeStep();
          const did = await old.call(this);
          const changed = await hooks.afterStep();
          return did || changed;
        },
      saveData: (old) =>
        function (this: SyncLike) {
          if (!hooks.failClosed) return old.call(this);
          const p = this.pause;
          this.pause = true;
          try {
            return old.call(this);
          } finally {
            this.pause = p;
          }
        },
      setPause: (old) =>
        function (this: SyncLike, pause: boolean) {
          if (hooks.internalPause) return old.call(this, pause);
          hooks.userPaused = pause;
          hooks.app.saveLocalStorage(LOCAL_KEYS.userPaused, pause);
          if (pause || !hooks.versionHold) return old.call(this, pause);
          // The version guard holds: keep the user's choice for later, but stay paused.
          hooks.onResumeRefused?.();
          return old.call(this, true);
        },
    });
    this.unpatch = () => {
      unfilter();
      unsync();
    };
    filter.filterCache = {};
    this.hooked = true;
  }

  private async beforeStep(): Promise<void> {
    for (const f of this.features) await f.beforeStep?.();
  }

  private async afterStep(): Promise<boolean> {
    let again = false;
    for (const f of this.features) again = (await f.afterStep?.()) === true || again;
    return again;
  }

  /** Lets Sync run with the user's own pause choice, after persisting the paused state if needed. Stays paused while the version guard holds. */
  async resume(): Promise<void> {
    if (this.failClosed) await this.persistPause();
    this.setPauseInternal(this.userPaused || this.versionHold);
    void this.sync!.requestSync();
  }

  /** Pauses Sync while the version guard holds, and otherwise restores the user's own choice. Call after anything the guard depends on changed. */
  applyVersionGuard(): void {
    if (!this.hooked) return;
    const pause = this.userPaused || this.versionHold;
    if (this.sync!.pause !== pause) this.setPauseInternal(pause);
  }

  /** The user accepts the running Obsidian version on this device: the guard lets go. */
  acceptVersion(): void {
    if (!this.versionAccepted) {
      this.acceptedVersions = [...this.acceptedVersions, this.appVersion];
      this.app.saveLocalStorage(LOCAL_KEYS.acceptedVersions, this.acceptedVersions);
    }
    this.applyVersionGuard();
  }

  /** Writes Sync's state now, so the saved pause matches whether fail-closed is needed. */
  async persistPause(): Promise<void> {
    this.sync!.dirty = true;
    await this.sync!.saveData();
  }

  private setPauseInternal(pause: boolean): void {
    this.internalPause = true;
    try {
      this.sync!.setPause(pause);
    } finally {
      this.internalPause = false;
    }
  }

  /**
   * Changes the filter: runs `fn`, which changes what the features block,
   * inside Sync's `changeFilter`. Returns true when files were queued for
   * download as a result. Does nothing unless hooked.
   */
  refilter(fn: () => void): boolean {
    if (!this.hooked) return false;
    const sync = this.sync!;
    const before = sync.newServerFiles.length;
    sync.changeFilter(fn);
    return sync.newServerFiles.length !== before;
  }

  /** The plugin is being disabled: every feature drops what it blocks, through `changeFilter`, and the hooks go inactive. */
  releaseAll(): void {
    if (!this.hooked) return;
    this.sync!.changeFilter(() => {
      for (const f of this.features) f.release?.();
      this.hooked = false;
    });
  }

  /** Any other unload (reload, quit): keeps Sync paused in memory while it runs unfiltered. */
  deactivate(): void {
    if (this.failClosed) this.sync!.pause = true;
    this.hooked = false;
  }

  /** Removes the patches and Sync's cached filter results. */
  remove(): void {
    const sync = this.sync;
    if (sync) {
      this.unpatch?.();
      sync.filter.filterCache = {};
    }
    this.unpatch = null;
    this.hooked = false;
  }

  /** After a disable: saves Sync's real state, with the user's own pause choice, and lets it catch up without the plugin. */
  async runUnhooked(): Promise<void> {
    const sync = this.sync!;
    // The version guard may have held Sync paused. The patches are off, so this isn't recorded as the user's choice.
    if (sync.pause !== this.userPaused) sync.setPause(this.userPaused);
    sync.dirty = true;
    await sync.saveData();
    void sync.requestSync();
  }
}
