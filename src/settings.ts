/**
 * Both stores of settings, their shapes, defaults and versions:
 * - synced settings in the plugin's `data.json`, the same on every device;
 * - per-device settings in Obsidian's local storage, never synced.
 *
 * Loading migrates older data and never writes. A device whose plugin is older
 * than the data reads what it understands and writes nothing.
 */

import { LOCAL_MIGRATIONS, SYNCED_MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, versionOf } from "./migrations/migration.ts";
import { normalizeTags } from "./features/tag-blocking/tags.ts";

// ---- Synced settings (data.json) ----

export const SYNCED_VERSION = SYNCED_MIGRATIONS.length;

export interface SyncedSettings {
  trackedTags: string[];
}

export const SYNCED_DEFAULTS: SyncedSettings = { trackedTags: [] };

export interface LoadedSynced {
  /** The settings this version understands. */
  settings: SyncedSettings;
  /** Everything stored, migrated to the current version, defaults filled in, unknown keys kept. */
  data: Record<string, unknown>;
  /** The data comes from a newer version of the plugin, or has a version this one can't read. */
  newer: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads `data.json` as loaded: migrates it, then fills in defaults. */
export function loadSynced(raw: unknown): LoadedSynced {
  const data: Record<string, unknown> = isRecord(raw) ? structuredClone(raw) : {};
  const version = versionOf(data.version);
  const newer = version === null || version > SYNCED_VERSION;
  if (!newer) {
    runMigrations(data, version, SYNCED_MIGRATIONS, (d, v) => (d.version = v));
    for (const [k, v] of Object.entries(SYNCED_DEFAULTS)) if (!(k in data)) data[k] = structuredClone(v);
  }
  const tags = data.trackedTags;
  return { settings: { trackedTags: Array.isArray(tags) ? normalizeTags(tags.filter((t) => typeof t === "string")) : [] }, data, newer };
}

/** How the store reads and writes `data.json`: the plugin's `loadData` and `saveData`. */
export interface SettingsIO {
  load(): Promise<unknown>;
  save(data: Record<string, unknown>): Promise<void>;
}

/**
 * The synced settings. A save reads `data.json` again and writes only the
 * keys changed here, so changes Sync brought meanwhile and keys this version
 * doesn't know are kept. Loads and saves are queued, so they never interleave.
 */
export class SyncedSettingsStore {
  settings: SyncedSettings = structuredClone(SYNCED_DEFAULTS);
  /** `data.json` is from a newer version: it is read, never written. */
  readOnly = false;
  private io: SettingsIO;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(io: SettingsIO) {
    this.io = io;
  }

  /** Reads `data.json`. */
  load(): Promise<void> {
    return this.queued(async () => {
      this.apply(loadSynced(await this.io.load()));
    });
  }

  /** Writes `patch` over what's on disk now. Returns false, writing nothing, when the file is from a newer version. */
  save(patch: Partial<SyncedSettings>): Promise<boolean> {
    return this.queued(async () => {
      const disk = loadSynced(await this.io.load());
      if (disk.newer) {
        this.apply(disk);
        return false;
      }
      const data = { ...disk.data, ...structuredClone(patch), version: SYNCED_VERSION };
      await this.io.save(data);
      this.apply(loadSynced(data));
      return true;
    });
  }

  private apply(loaded: LoadedSynced): void {
    this.settings = loaded.settings;
    this.readOnly = loaded.newer;
  }

  private queued<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }
}

// ---- Per-device settings (local storage) ----

export const LOCAL_VERSION = LOCAL_MIGRATIONS.length;

/** Obsidian's per-vault, per-device storage: `app.loadLocalStorage` and `app.saveLocalStorage`. */
export interface LocalStore {
  loadLocalStorage(key: string): unknown;
  saveLocalStorage(key: string, value: unknown): void;
}

export const LOCAL_KEYS = {
  version: "sync-privacy:version",
  /** Random id naming this device's manifest. */
  deviceId: "sync-privacy:deviceId",
  blockList: "sync-privacy:blockList",
  protectLocal: "sync-privacy:protectLocal",
  /** The user's own Sync pause choice. */
  userPaused: "sync-privacy:userPaused",
  /** Last readable contents of other devices' manifests. */
  manifests: "sync-privacy:manifests",
  /** Obsidian versions the user accepted on this device (FR-20). */
  acceptedVersions: "sync-privacy:acceptedVersions",
  /** The last unverified Obsidian version a device without a block list warned about. */
  versionWarned: "sync-privacy:versionWarned",
} as const;

export interface LocalSettings {
  deviceId: string | null;
  blockList: string[];
  protectLocal: boolean;
  userPaused: boolean;
  /** Manifest path -> entries as stored by `entriesToJSON`. */
  manifests: Record<string, unknown>;
  acceptedVersions: string[];
  versionWarned: string | null;
}

export const LOCAL_DEFAULTS: LocalSettings = {
  deviceId: null,
  blockList: [],
  protectLocal: true,
  userPaused: false,
  manifests: {},
  acceptedVersions: [],
  versionWarned: null,
};

/**
 * Migrates the per-device settings to the current version. Returns false,
 * writing nothing, when they come from a newer version of the plugin.
 */
export function migrateLocal(store: LocalStore): boolean {
  const version = versionOf(store.loadLocalStorage(LOCAL_KEYS.version));
  if (version === null || version > LOCAL_VERSION) return false;
  if (version < LOCAL_VERSION)
    runMigrations(store, version, LOCAL_MIGRATIONS, (s, v) => s.saveLocalStorage(LOCAL_KEYS.version, v));
  return true;
}

/** Reads the per-device settings, current version, with defaults for anything missing or malformed. */
export function readLocal(store: LocalStore): LocalSettings {
  const get = (k: keyof typeof LOCAL_KEYS) => store.loadLocalStorage(LOCAL_KEYS[k]);
  const id = get("deviceId");
  const blockList = get("blockList");
  const manifests = get("manifests");
  const accepted = get("acceptedVersions");
  const warned = get("versionWarned");
  return {
    deviceId: typeof id === "string" && /^[0-9a-f]{8,}$/.test(id) ? id : LOCAL_DEFAULTS.deviceId,
    blockList: Array.isArray(blockList) ? normalizeTags(blockList.filter((t) => typeof t === "string")) : [],
    protectLocal: get("protectLocal") !== false,
    userPaused: get("userPaused") === true,
    manifests: isRecord(manifests) ? manifests : {},
    acceptedVersions: Array.isArray(accepted) ? accepted.filter((v) => typeof v === "string") : [],
    versionWarned: typeof warned === "string" ? warned : LOCAL_DEFAULTS.versionWarned,
  };
}
