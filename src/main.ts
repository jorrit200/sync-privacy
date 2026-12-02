import { Notice, Plugin } from "obsidian";
import { type AppLike, type Settings, SyncPrivacy } from "./engine.ts";
import { SyncPrivacySettingTab } from "./settings-tab.ts";

export default class SyncPrivacyPlugin extends Plugin {
  engine!: SyncPrivacy;

  async onload(): Promise<void> {
    this.engine = new SyncPrivacy({
      app: this.app as unknown as AppLike,
      loadSettings: async () => (await this.loadData()) as Partial<Settings> | null,
      saveSettings: (s) => this.saveData(s),
      // The engine only notifies about failures: keep them until clicked.
      notify: (m) => new Notice(m, 0),
      hashFile: (p) => this.hashFile(p),
    });
    this.addSettingTab(new SyncPrivacySettingTab(this.app, this));
    this.app.workspace.onLayoutReady(() => void this.engine.start());
  }

  /** SHA-256 hex of the file's bytes, the hash Obsidian Sync uses. */
  private async hashFile(path: string): Promise<string | null> {
    try {
      const data = await this.app.vault.adapter.readBinary(path);
      const digest = await crypto.subtle.digest("SHA-256", data);
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      return null;
    }
  }

  onunload(): void {
    // Disabling or uninstalling removes the plugin from enabledPlugins before
    // unloading it; a reload or quit doesn't.
    const enabled = (this.app as unknown as { plugins?: { enabledPlugins?: Set<string> } }).plugins?.enabledPlugins;
    if (enabled && !enabled.has(this.manifest.id)) void this.engine.stop();
    else this.engine.unload();
  }

  async onExternalSettingsChange(): Promise<void> {
    const s = (await this.loadData()) as Partial<Settings> | null;
    if (Array.isArray(s?.trackedTags)) await this.engine.setTrackedTags(s.trackedTags);
  }
}
