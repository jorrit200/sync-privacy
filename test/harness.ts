// Several fake devices sharing one fake Sync server, each optionally running
// sync-privacy. Tests describe behaviour in terms of devices, notes and the
// server, so they don't depend on how the engine is built inside.

import { SyncPrivacy } from "../src/engine.ts";
import { FakeApp } from "./fake-obsidian.ts";
import { FakeServer, hashOf } from "./fake-sync.ts";

export type PluginState = "enabled" | "missing" | "crashed";

export class Device {
  name: string;
  world: World;
  app!: FakeApp;
  engine: SyncPrivacy | null = null;
  notices: string[] = [];
  /** The plugin's synced settings file (data.json). */
  settings: unknown = null;
  files = new Map<string, string>();
  local = new Map<string, unknown>();
  /** The Obsidian version the host reports. */
  appVersion = "1.15.1";

  constructor(world: World, name: string) {
    this.world = world;
    this.name = name;
  }

  get sync() {
    return this.app.sync;
  }

  /** Starts the app: Sync (a core plugin) first, then sync-privacy if present. */
  async boot(plugin: PluginState = "enabled", opts: { syncPaused?: boolean } = {}): Promise<void> {
    const data = this.app?.sync.persisted ?? undefined;
    this.app = new FakeApp(this.name, this.world.server, this.files, this.local, data ?? undefined);
    if (opts.syncPaused) this.app.sync.pause = true;
    this.app.sync.connect();
    await tick();
    // Core plugins load and Sync starts before community plugins.
    await this.app.sync.requestSync();
    if (plugin === "crashed") return;
    if (plugin === "enabled") await this.enable();
  }

  async enable(): Promise<void> {
    this.engine = new SyncPrivacy({
      app: this.app,
      loadSettings: async () => structuredClone(this.settings),
      saveSettings: async (s: unknown) => {
        this.settings = structuredClone(s);
      },
      appVersion: this.appVersion,
      notify: (m: string) => this.notices.push(m),
      hashFile: async (p: string) => {
        const c = this.files.get(p);
        return c === undefined ? null : hashOf(c);
      },
      debounceMs: 0,
    });
    await this.engine.start();
  }

  /** Disables the plugin from the settings (Obsidian calls onunload). */
  async disable(): Promise<void> {
    await this.engine?.stop();
    this.engine = null;
  }

  /** Quits the app without unloading anything, like a crash or a kill. */
  async quit(): Promise<void> {
    this.app.sync.disconnect();
    this.engine = null;
  }

  async restart(plugin: PluginState = "enabled"): Promise<void> {
    await this.quit();
    await this.boot(plugin);
  }

  async write(path: string, content: string): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f) await this.app.vault.modify(f, content);
    else await this.app.vault.create(path, content);
  }

  async remove(path: string): Promise<void> {
    await this.app.vault.delete(this.app.vault.getAbstractFileByPath(path)!);
  }

  async rename(from: string, to: string): Promise<void> {
    await this.app.vault.rename(this.app.vault.getAbstractFileByPath(from)!, to);
  }

  has(path: string): boolean {
    return this.files.has(path);
  }

  read(path: string): string | undefined {
    return this.files.get(path);
  }
}

export class World {
  server = new FakeServer();
  devices: Device[] = [];

  async device(name: string, plugin: PluginState = "enabled", opts: { syncPaused?: boolean } = {}): Promise<Device> {
    const d = new Device(this, name);
    this.devices.push(d);
    await d.boot(plugin, opts);
    return d;
  }

  /** Runs timers and every device's sync until nothing changes anymore. */
  async settle(): Promise<void> {
    for (let round = 0; round < 200; round++) {
      await tick();
      const before = this.server.log.length + this.devices.reduce((n, d) => n + d.sync.syncLog.length, 0);
      for (const d of this.devices) if (d.app) await d.sync.requestSync();
      await tick();
      const after = this.server.log.length + this.devices.reduce((n, d) => n + d.sync.syncLog.length, 0);
      if (after === before) return;
    }
    throw new Error("world did not settle");
  }
}

export async function tick(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

export const note = (tags: string[], body = "text") =>
  (tags.length ? `---\ntags:\n${tags.map((t) => `  - ${t}`).join("\n")}\n---\n` : "") + body + "\n";
