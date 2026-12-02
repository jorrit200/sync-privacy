// A fake of Obsidian Sync's client engine and server, modelled on the core
// "sync" plugin of Obsidian 1.15.1. Field and method names match the real
// internals sync-privacy hooks (filter, changeFilter, newServerFiles,
// serverFiles, localFiles, pause, saveData, _sync). The decision logic of one
// _sync() step follows the real order: pending remote changes first, then
// remote deletions of files missing locally, then uploads (smallest first).
// Merging, folders, special files and retries are left out.

export interface ServerFile {
  uid: number;
  path: string;
  hash: string;
  size: number;
  mtime: number;
  folder: boolean;
  deleted: boolean;
  device: string;
  initial?: boolean;
}

export interface LocalFile {
  path: string;
  hash: string;
  size: number;
  mtime: number;
  folder: boolean;
  /** Hash of the content last exchanged with the server, set on upload and download. */
  synchash: string;
}

export function hashOf(content: string): string {
  let h = 2166136261;
  for (let i = 0; i < content.length; i++) {
    h ^= content.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0") + ":" + content.length;
}

/** The remote vault. Keeps every version of every path, in push order. */
export class FakeServer {
  files = Object.create(null) as Record<string, ServerFile>;
  contents = new Map<number, string>();
  /** Every push, in order, for asserting upload order. */
  log: ServerFile[] = [];
  private clients = new Set<FakeSync>();
  private nextUid = 1;

  connect(client: FakeSync): void {
    this.clients.add(client);
    for (const f of Object.values(this.files)) client.onPush({ ...f, initial: true });
  }

  disconnect(client: FakeSync): void {
    this.clients.delete(client);
  }

  push(from: FakeSync, path: string, content: string | null, deleted: boolean): ServerFile {
    const file: ServerFile = {
      uid: this.nextUid++,
      path,
      hash: content === null ? "" : hashOf(content),
      size: content === null ? 0 : content.length,
      mtime: Date.now(),
      folder: false,
      deleted,
      device: from.deviceName,
    };
    if (content !== null) this.contents.set(file.uid, content);
    this.files[path] = file;
    this.log.push(file);
    for (const c of this.clients) if (c !== from) c.onPush({ ...file });
    return file;
  }

  pull(uid: number): string {
    const c = this.contents.get(uid);
    if (c === undefined) throw new Error("no such version " + uid);
    return c;
  }

  /** Current content of a path, or null when absent or deleted. */
  current(path: string): string | null {
    const f = this.files[path];
    return !f || f.deleted ? null : this.pull(f.uid);
  }
}

/** Mirrors Sync's filter class: path-only decisions, cached per path. */
export class FakeFilter {
  allowTypes = new Set<string>();
  allowSpecialFiles = new Set<string>();
  ignoreFolders: string[] = [];
  filterCache: Record<string, boolean> = {};
  configDir: string;

  constructor(configDir: string) {
    this.configDir = configDir;
  }

  clearCache(): void {
    this.filterCache = {};
  }

  allowSyncFile(path: string, folder: boolean): boolean {
    const c = this.filterCache;
    return Object.hasOwn(c, path) ? c[path] : (c[path] = this._allowSyncFile(path, folder));
  }

  _allowSyncFile(path: string, folder: boolean): boolean {
    for (const n of this.ignoreFolders) if ((folder && path === n) || path.startsWith(n + "/")) return false;
    if (path.startsWith(this.configDir + "/")) return false;
    return true;
  }

  /** Applies a change and returns the server files it newly allows, shortest path first. */
  changeFilter(serverFiles: Record<string, ServerFile>, fn: (f: FakeFilter) => void): ServerFile[] {
    const before: ServerFile[] = [];
    for (const k in serverFiles) {
      const f = serverFiles[k];
      if (!this.allowSyncFile(f.path, f.folder)) before.push(f);
    }
    fn(this);
    this.clearCache();
    const now = before.filter((f) => this.allowSyncFile(f.path, f.folder));
    return now.sort((a, b) => a.path.length - b.path.length);
  }
}

/** What Sync persists between app starts (IndexedDB in the real app). */
export interface SyncData {
  deviceName: string;
  pause: boolean;
  remote: Record<string, ServerFile>;
  pending: ServerFile[];
  /** Like the real client, local file records (with synchash) survive a restart. */
  local: Record<string, LocalFile>;
  ignoreFolders: string[];
}

/** The local side a FakeSync reads from and writes to: the device's vault files. */
export interface SyncDisk {
  list(): string[];
  read(path: string): string | null;
  write(path: string, content: string): void;
  remove(path: string): void;
}

export class FakeSync {
  deviceName: string;
  server: FakeServer;
  disk: SyncDisk;
  filter: FakeFilter;
  pause = false;
  serverFiles = Object.create(null) as Record<string, ServerFile>;
  newServerFiles: ServerFile[] = [];
  localFiles = Object.create(null) as Record<string, LocalFile>;
  syncLog: { info: string; file: string }[] = [];
  /** The persisted state, as the next app start will load it. */
  persisted: SyncData | null = null;
  ready = true;
  syncing = false;
  /** Set once the saved state is loaded, at layout ready in the real app. */
  dataLoaded = true;

  constructor(deviceName: string, server: FakeServer, disk: SyncDisk, configDir = ".obsidian", data?: SyncData) {
    this.deviceName = deviceName;
    this.server = server;
    this.disk = disk;
    this.filter = new FakeFilter(configDir);
    if (data) {
      this.pause = data.pause;
      this.serverFiles = structuredClone(data.remote);
      this.localFiles = structuredClone(data.local);
      this.newServerFiles = structuredClone(data.pending);
      this.filter.ignoreFolders = [...data.ignoreFolders];
      this.persisted = structuredClone(data);
    }
    this.scanFiles();
  }

  connect(): void {
    this.server.connect(this);
  }

  disconnect(): void {
    this.server.disconnect(this);
  }

  onPush(file: ServerFile): void {
    this.newServerFiles.push(file);
  }

  scanFiles(): void {
    const seen = new Set<string>();
    for (const path of this.disk.list()) {
      seen.add(path);
      const content = this.disk.read(path)!;
      const synchash = this.localFiles[path]?.synchash ?? "";
      this.localFiles[path] = { path, hash: hashOf(content), size: content.length, mtime: Date.now(), folder: false, synchash };
    }
    for (const p in this.localFiles) if (!seen.has(p)) delete this.localFiles[p];
  }

  setPause(p: boolean): void {
    this.pause = p;
    void this.saveData();
  }

  changeFilter(fn: (f: FakeFilter) => void): void {
    const now = this.filter.changeFilter(this.serverFiles, fn);
    this.newServerFiles.unshift(...now);
  }

  setIgnoreFolders(folders: string[]): void {
    this.changeFilter((f) => {
      f.ignoreFolders = folders;
    });
    void this.saveData();
  }

  async saveData(): Promise<void> {
    this.persisted = structuredClone({
      deviceName: this.deviceName,
      pause: this.pause,
      remote: this.serverFiles,
      pending: this.newServerFiles,
      local: this.localFiles,
      ignoreFolders: this.filter.ignoreFolders,
    });
  }

  async requestSync(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      while (!this.pause && (await this._sync()));
    } finally {
      this.syncing = false;
    }
  }

  private download(path: string, file: ServerFile): void {
    this.disk.write(path, this.server.pull(file.uid));
    const content = this.disk.read(path)!;
    const h = hashOf(content);
    this.localFiles[path] = { path, hash: h, size: content.length, mtime: Date.now(), folder: false, synchash: h };
  }

  private log(info: string, file: string): void {
    this.syncLog.push({ info, file });
  }

  /** One step. Returns true when it did something and should be called again. */
  async _sync(): Promise<boolean> {
    if (this.pause) return false;
    this.scanFiles();
    const { localFiles: r, serverFiles: n, newServerFiles: a, filter: l } = this;

    if (a.length > 0) {
      const y = a[0];
      const k = y.path;
      const E = n[k];
      const x = r[k];
      const accept = (keepPrevious = false) => {
        if (!keepPrevious) n[k] = y;
        a.splice(0, 1);
        void this.saveData();
        return true;
      };
      if (!l.allowSyncFile(k, y.folder)) return accept();
      if (x && !y.deleted && x.hash === y.hash) return accept();
      for (let m = 1; m < a.length; m++) if (a[m].path === k) return accept(true);
      if (!x) {
        if (y.deleted) return accept();
        this.log("Downloading", k);
        this.download(k, y);
        return accept();
      }
      if (y.deleted) {
        if (E && x.hash === E.hash) {
          this.log("Deleting", k);
          this.disk.remove(k);
        }
        return accept();
      }
      if (E && x.hash === E.hash) {
        // Unchanged locally since the last sync: take the remote version.
        this.log("Downloading", k);
        this.download(k, y);
        return accept();
      }
      if (E && y.hash === E.hash) {
        // Changed locally, nothing new remotely: keep the local edit.
        this.log("Rejected server change", k);
        return accept(true);
      }
      // Changed on both sides. The real app merges markdown; remote wins here.
      this.log("Downloading", k);
      this.download(k, y);
      return accept();
    }

    if (!this.ready) return false;

    let f: ServerFile | null = null;
    for (const v in n) {
      const y = n[v];
      if (Object.hasOwn(r, v)) continue;
      if (y.deleted) {
        delete n[v];
        continue;
      }
      if (!l.allowSyncFile(v, y.folder)) continue;
      if (!f || y.path.length > f.path.length) f = y;
    }
    if (f) {
      this.log("Deleting remote file", f.path);
      n[f.path] = this.server.push(this, f.path, null, true);
      void this.saveData();
      return true;
    }

    let b: LocalFile | null = null;
    for (const v in r) {
      const y = r[v];
      const k = n[v];
      if (k && !k.deleted && y.hash === k.hash) continue;
      if (!l.allowSyncFile(v, y.folder)) continue;
      if (!b || y.size < b.size) b = y;
    }
    if (b) {
      this.log("Uploading file", b.path);
      n[b.path] = this.server.push(this, b.path, this.disk.read(b.path), false);
      b.synchash = n[b.path].hash;
      void this.saveData();
      return true;
    }
    return false;
  }
}
