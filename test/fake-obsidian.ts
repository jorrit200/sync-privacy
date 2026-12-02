// A fake Obsidian app for one device: vault, metadata cache, local storage and
// the core Sync plugin (see fake-sync.ts). Only the parts sync-privacy uses.

import { FakeSync, type FakeServer, type SyncData, type SyncDisk } from "./fake-sync.ts";

type Handler = (...args: unknown[]) => unknown;
/** What callers pass: a handler typed for one event's arguments. */
type Listener = (...args: never[]) => unknown;
interface EventRef {
  e: Events;
  name: string;
  fn: Handler;
}

class Events {
  private handlers = new Map<string, Set<EventRef>>();
  on(name: string, fn: Listener): EventRef {
    // Like Obsidian's own event bus, arguments are typed per event only by convention.
    const ref = { e: this, name, fn: fn as Handler };
    if (!this.handlers.has(name)) this.handlers.set(name, new Set());
    this.handlers.get(name)!.add(ref);
    return ref;
  }
  off(name: string, fn: Listener): void {
    for (const r of this.handlers.get(name) ?? []) if (r.fn === fn) this.handlers.get(name)!.delete(r);
  }
  offref(ref: EventRef): void {
    this.handlers.get(ref.name)?.delete(ref);
  }
  trigger(name: string, ...args: unknown[]): void {
    for (const r of [...(this.handlers.get(name) ?? [])]) r.fn(...args);
  }
}

export class TFile {
  path: string;
  constructor(path: string) {
    this.path = path;
  }
  get name(): string {
    return this.path.split("/").pop()!;
  }
  get extension(): string {
    const i = this.name.lastIndexOf(".");
    return i < 0 ? "" : this.name.slice(i + 1);
  }
  get basename(): string {
    const i = this.name.lastIndexOf(".");
    return i < 0 ? this.name : this.name.slice(0, i);
  }
}

export interface CachedMetadata {
  frontmatter?: { tags?: string[] | string };
  tags?: { tag: string }[];
}

/** Tags as Obsidian's metadata cache reports them: frontmatter list and inline #tags. */
export function parseMetadata(content: string): CachedMetadata {
  const cache: CachedMetadata = {};
  let body = content;
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(content);
  if (fm) {
    body = content.slice(fm[0].length);
    const lines = fm[1].split("\n");
    const i = lines.findIndex((l) => /^tags:/.test(l));
    if (i >= 0) {
      const inline = lines[i].slice(5).trim();
      let tags: string[] = [];
      if (inline.startsWith("[")) tags = inline.slice(1, -1).split(",").map((t) => t.trim());
      else if (inline) tags = [inline];
      else for (let j = i + 1; j < lines.length && /^\s+- /.test(lines[j]); j++) tags.push(lines[j].replace(/^\s+- /, "").trim());
      cache.frontmatter = { tags: tags.filter(Boolean) };
    }
  }
  body = body.replace(/^```[\s\S]*?^```/gm, "");
  const inline = [...body.matchAll(/(?:^|\s)(#[\p{L}\p{N}_/-]+)/gu)].map((m) => ({ tag: m[1] }));
  if (inline.length) cache.tags = inline;
  return cache;
}

class FakeVault extends Events {
  configDir = ".obsidian";
  files = new Map<string, string>();
  private objects = new Map<string, TFile>();
  private app: FakeApp;
  constructor(app: FakeApp) {
    super();
    this.app = app;
  }

  private obj(path: string): TFile {
    let f = this.objects.get(path);
    if (!f) this.objects.set(path, (f = new TFile(path)));
    return f;
  }

  adapter = {
    read: async (path: string): Promise<string> => {
      const c = this.files.get(path);
      if (c === undefined) throw new Error("ENOENT " + path);
      return c;
    },
    write: async (path: string, data: string): Promise<void> => this.write(path, data),
    exists: async (path: string): Promise<boolean> =>
      this.files.has(path) || [...this.files.keys()].some((p) => p.startsWith(path + "/")),
    list: async (dir: string): Promise<{ files: string[]; folders: string[] }> => {
      const files: string[] = [];
      const folders = new Set<string>();
      for (const p of this.files.keys()) {
        if (!p.startsWith(dir + "/")) continue;
        const rest = p.slice(dir.length + 1);
        if (rest.includes("/")) folders.add(dir + "/" + rest.split("/")[0]);
        else files.push(p);
      }
      return { files, folders: [...folders] };
    },
  };

  async createFolder(_path: string): Promise<void> {}

  getMarkdownFiles(): TFile[] {
    return [...this.files.keys()].filter((p) => p.endsWith(".md")).map((p) => this.obj(p));
  }
  getFiles(): TFile[] {
    return [...this.files.keys()].map((p) => this.obj(p));
  }
  getAbstractFileByPath(path: string): TFile | null {
    return this.files.has(path) ? this.obj(path) : null;
  }
  async read(file: TFile): Promise<string> {
    const c = this.files.get(file.path);
    if (c === undefined) throw new Error("ENOENT " + file.path);
    return c;
  }
  cachedRead = (file: TFile): Promise<string> => this.read(file);
  async create(path: string, data: string): Promise<TFile> {
    if (this.files.has(path)) throw new Error("File already exists.");
    this.write(path, data);
    return this.obj(path);
  }
  async modify(file: TFile, data: string): Promise<void> {
    this.write(file.path, data);
  }
  async process(file: TFile, fn: (data: string) => string): Promise<string> {
    const next = fn(await this.read(file));
    this.write(file.path, next);
    return next;
  }
  async delete(file: TFile): Promise<void> {
    this.remove(file.path);
  }
  async trash(file: TFile): Promise<void> {
    this.remove(file.path);
  }
  async rename(file: TFile, to: string): Promise<void> {
    const content = this.files.get(file.path)!;
    const from = file.path;
    this.files.delete(from);
    this.objects.delete(from);
    file.path = to;
    this.objects.set(to, file);
    this.files.set(to, content);
    this.trigger("rename", file, from);
    this.app.metadataCache.renamed(file, from);
  }

  // SyncDisk: Sync writes through the adapter but the vault still sees the events.
  list(): string[] {
    return [...this.files.keys()];
  }
  read_(path: string): string | null {
    return this.files.get(path) ?? null;
  }
  write(path: string, content: string): void {
    const existed = this.files.has(path);
    this.files.set(path, content);
    const f = this.obj(path);
    this.trigger(existed ? "modify" : "create", f);
    this.app.metadataCache.update(f, content);
  }
  remove(path: string): void {
    if (!this.files.has(path)) return;
    const f = this.obj(path);
    this.files.delete(path);
    this.objects.delete(path);
    this.trigger("delete", f);
    this.app.metadataCache.removed(f);
  }
}

class FakeMetadataCache extends Events {
  private cache = new Map<string, CachedMetadata>();
  getFileCache(file: TFile): CachedMetadata | null {
    return this.cache.get(file.path) ?? null;
  }
  getCache(path: string): CachedMetadata | null {
    return this.cache.get(path) ?? null;
  }
  update(file: TFile, content: string): void {
    if (!file.path.endsWith(".md")) return;
    const data = parseMetadata(content);
    this.cache.set(file.path, data);
    // The real cache parses in a worker and reports later.
    setTimeout(() => this.trigger("changed", file, content, data), 0);
  }
  removed(file: TFile): void {
    const prev = this.cache.get(file.path) ?? null;
    this.cache.delete(file.path);
    setTimeout(() => this.trigger("deleted", file, prev), 0);
  }
  renamed(file: TFile, from: string): void {
    const c = this.cache.get(from);
    this.cache.delete(from);
    if (c) this.cache.set(file.path, c);
  }
}

export class FakeApp {
  vault: FakeVault;
  metadataCache = new FakeMetadataCache();
  workspace = new Events();
  localStorage = new Map<string, unknown>();
  sync: FakeSync;
  internalPlugins: { getPluginById(id: string): { enabled: boolean; instance: unknown } | null };
  appId: string;

  constructor(deviceName: string, server: FakeServer, files: Map<string, string>, local: Map<string, unknown>, data?: SyncData) {
    this.appId = deviceName;
    this.vault = new FakeVault(this);
    this.vault.files = files;
    for (const [p, c] of files) this.metadataCache.update(this.vault.getAbstractFileByPath(p)!, c);
    this.localStorage = local;
    const disk: SyncDisk = {
      list: () => this.vault.list(),
      read: (p) => this.vault.read_(p),
      write: (p, c) => this.vault.write(p, c),
      remove: (p) => this.vault.remove(p),
    };
    this.sync = new FakeSync(deviceName, server, disk, this.vault.configDir, data);
    const sync = this.sync;
    this.internalPlugins = {
      getPluginById: (id) => (id === "sync" ? { enabled: true, instance: sync } : null),
    };
  }

  loadLocalStorage(key: string): unknown {
    return this.localStorage.has(key) ? structuredClone(this.localStorage.get(key)) : null;
  }
  saveLocalStorage(key: string, value: unknown): void {
    if (value === null || value === undefined) this.localStorage.delete(key);
    else this.localStorage.set(key, structuredClone(value));
  }
}
