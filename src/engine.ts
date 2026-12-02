/**
 * The sync-privacy core: loads and saves the settings, hooks Obsidian Sync
 * through `SyncHooks`, and runs the features on top of it. Tag blocking
 * (`features/tag-blocking/`) is the first feature.
 *
 * Everything Obsidian-specific comes in through `Host`, so the engine runs
 * against the real app and against the test fakes alike.
 */

import { TagBlocking, type TagBlockingApp } from "./features/tag-blocking/tag-blocking.ts";
import { normalizeTags } from "./features/tag-blocking/tags.ts";
import { SyncedSettingsStore, migrateLocal, readLocal } from "./settings.ts";
import { type HooksApp, SyncHooks } from "./sync/hooks.ts";

/** Status listeners are called at most this often. */
const CHANGE_INTERVAL_MS = 500;

/** The parts of Obsidian the engine and its features use. */
export interface AppLike extends HooksApp, TagBlockingApp {}

export interface Host {
  app: AppLike;
  /** Reads the synced settings file (`data.json`) as stored. */
  loadSettings(): Promise<unknown>;
  /** Writes the whole synced settings file. */
  saveSettings(data: Record<string, unknown>): Promise<void>;
  notify(message: string): void;
  /** The running Obsidian version (`apiVersion`). */
  appVersion: string;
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

export class SyncPrivacy {
  private host: Host;
  private app: AppLike;
  private hooks: SyncHooks;
  private tagBlocking: TagBlocking;

  private settings: SyncedSettingsStore;
  /** The user's own Sync pause choice, as loaded. */
  private userPaused = false;
  /** Local storage comes from a newer version: nothing is read from or written to it. */
  private localNewer = false;
  /** The user was told the synced settings are read-only. */
  private toldReadOnly = false;

  private listeners = new Set<(status: Status) => void>();
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastNotified = 0;
  private lastStatus = "";

  constructor(host: Host) {
    this.host = host;
    this.app = host.app;
    this.settings = new SyncedSettingsStore({ load: () => host.loadSettings(), save: (d) => host.saveSettings(d) });
    this.hooks = new SyncHooks(this.app, host.appVersion);
    this.tagBlocking = new TagBlocking({
      app: this.app,
      hooks: this.hooks,
      hashFile: (p) => host.hashFile(p),
      debounceMs: host.debounceMs ?? 300,
      trackedTags: () => this.settings.settings.trackedTags,
      changed: () => this.changed(),
    });
    this.hooks.add(this.tagBlocking);
  }

  get manifestPath(): string {
    return this.tagBlocking.manifestPath;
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
      this.hooks.pauseUnhooked();
      return;
    }

    // On failure, the hooks pause Sync while the block list is set.
    const failure = await this.hooks.attach();
    if (failure === "unexpected") {
      this.host.notify(
        `sync-privacy: Obsidian Sync doesn't look as expected (${this.hooks.problems.join(", ")}). ` +
          (this.tagBlocking.blockList.length ? "Sync stays paused to keep blocked notes safe." : "Tag blocking is unavailable."),
      );
      return;
    }
    if (failure === "not loaded") {
      this.host.notify("sync-privacy: Obsidian Sync didn't finish loading; tag blocking is not active.");
      return;
    }
    this.hooks.install(this.userPaused);
    await this.tagBlocking.start();
    await this.hooks.resume();
  }

  /** User disabled or uninstalled the plugin: let Sync catch up on everything, then run plainly. */
  async stop(): Promise<void> {
    if (!this.hooks.hooked) return this.teardown();
    this.hooks.releaseAll();
    this.teardown();
    await this.hooks.runUnhooked();
  }

  /** Any other unload (reload, quit): keep Sync paused while unfiltered. */
  unload(): void {
    this.hooks.deactivate();
    this.teardown();
  }

  private teardown(): void {
    this.hooks.remove();
    this.tagBlocking.teardown();
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = null;
  }

  // ---- settings ----

  async setBlockList(tags: string[]): Promise<void> {
    if (this.localNewer) return;
    const wasFailClosed = this.hooks.failClosed;
    this.tagBlocking.setBlockList(tags);
    this.changed();
    if (!this.hooks.hooked) return;
    this.tagBlocking.refilter();
    if (this.hooks.failClosed !== wasFailClosed) await this.hooks.persistPause();
    void this.hooks.sync!.requestSync();
  }

  async setProtectLocal(protect: boolean): Promise<void> {
    if (this.localNewer) return;
    this.tagBlocking.setProtectLocal(protect);
    this.changed();
    if (!this.hooks.hooked) return;
    this.tagBlocking.refilter();
    void this.hooks.sync!.requestSync();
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
    if (!this.hooks.hooked || tracked.join("\n") === trackedBefore.join("\n")) return;
    this.tagBlocking.trackedTagsChanged();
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
    const tb = this.tagBlocking;
    return {
      hooked: this.hooks.hooked,
      problems: [...this.hooks.problems],
      localSettingsNewer: this.localNewer,
      settingsReadOnly: this.settings.readOnly,
      blockList: [...tb.blockList],
      trackedTags: [...this.settings.settings.trackedTags],
      blockedCount: tb.blockedCount,
      existingCopies: tb.existingCopies(),
      protectLocal: tb.protectLocal,
      manifestUpdated: tb.manifestUpdated,
      manifestPath: tb.manifestPath,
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
  removeExistingCopies(): Promise<string[]> {
    return this.tagBlocking.removeExistingCopies();
  }

  // ---- local state ----

  /** Reads the per-device settings. False, reading and writing nothing, when they're from a newer version. */
  private loadLocal(): boolean {
    if (!migrateLocal(this.app)) return false;
    const local = readLocal(this.app);
    this.tagBlocking.load(local);
    this.userPaused = local.userPaused;
    return true;
  }
}
