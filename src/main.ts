import { type App, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { type AppLike, type Settings, SyncPrivacy } from "./engine.ts";

const splitTags = (s: string) => s.split(/[,\s]+/).filter(Boolean);

export default class SyncPrivacyPlugin extends Plugin {
  engine!: SyncPrivacy;

  async onload(): Promise<void> {
    this.engine = new SyncPrivacy({
      app: this.app as unknown as AppLike,
      loadSettings: async () => (await this.loadData()) as Partial<Settings> | null,
      saveSettings: (s) => this.saveData(s),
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

class SyncPrivacySettingTab extends PluginSettingTab {
  plugin: SyncPrivacyPlugin;

  constructor(app: App, plugin: SyncPrivacyPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    const engine = this.plugin.engine;
    const s = engine.status();
    containerEl.empty();

    if (!s.hooked) {
      const msg = s.problems.length
        ? `Not active: Obsidian Sync doesn't look as expected (${s.problems.join(", ")}).`
        : "Not active yet.";
      containerEl.createEl("p", { text: msg, cls: "mod-warning" });
    }

    // Applied explicitly, like the block list: dropping a tag while typing would unblock notes elsewhere.
    let tracked = s.trackedTags.join(", ");
    new Setting(containerEl)
      .setName("Tracked tags")
      .setDesc("Notes with these tags (or tags nested under them) are listed in this device's manifest. Synced to all devices.")
      .addText((t) =>
        t
          .setPlaceholder("personal, health")
          .setValue(tracked)
          .onChange((v) => {
            tracked = v;
          }),
      )
      .addButton((b) =>
        b.setButtonText("Apply").onClick(async () => {
          await engine.setTrackedTags(splitTags(tracked));
          new Notice(`sync-privacy: tracking ${engine.status().trackedTags.join(", ") || "nothing"}.`);
          this.display();
        }),
      );

    // Applied explicitly: applying while typing would briefly unblock notes and download them.
    let draft = s.blockList.join(", ");
    new Setting(containerEl)
      .setName("Block on this device")
      .setDesc(
        "Notes listed under these tags are not downloaded to this device. Only this device: never synced. " +
          "While this is set, Sync starts paused and resumes once this plugin has loaded.",
      )
      .addText((t) =>
        t
          .setPlaceholder("personal")
          .setValue(draft)
          .onChange((v) => {
            draft = v;
          }),
      )
      .addButton((b) =>
        b
          .setButtonText("Apply")
          .setCta()
          .onClick(async () => {
            await engine.setBlockList(splitTags(draft));
            new Notice(`sync-privacy: blocking ${engine.status().blockList.join(", ") || "nothing"} on this device.`);
            this.display();
          }),
      );

    new Setting(containerEl)
      .setName("Protect locally edited files")
      .setDesc(
        "Notes written or edited on this device stay here even when they carry a blocked tag. " +
          "Switching off will remove files locally, even if they were edited locally: once the server has their latest version. " +
          "Only this device: never synced.",
      )
      .addToggle((t) =>
        t.setValue(s.protectLocal).onChange(async (v) => {
          await engine.setProtectLocal(v);
          new Notice(v ? "sync-privacy: notes edited here stay here." : "sync-privacy: blocked notes are removed from this device once they're on the server.");
          this.display();
        }),
      );

    containerEl.createEl("h3", { text: "Status" });
    const when = s.manifestUpdated ? new Date(s.manifestUpdated).toLocaleString() : "never";
    containerEl.createEl("p", {
      text: `${s.blockedCount} note(s) blocked on this device. Manifests last read or written: ${when}. This device's manifest: ${s.manifestPath}.`,
    });

    new Setting(containerEl)
      .setName("Blocked notes still on this device")
      .setDesc(
        s.existingCopies.length
          ? `${s.existingCopies.length}: ${s.existingCopies.join(", ")}. Removing them deletes only the copies on this device, ` +
            "including edits made here that never reached the server."
          : "None.",
      )
      .addButton((b) =>
        b
          .setButtonText("Remove local copies")
          .setDisabled(!s.existingCopies.length)
          .setWarning()
          .onClick(async () => {
            const removed = await engine.removeExistingCopies();
            new Notice(`sync-privacy: removed ${removed.length} local cop${removed.length === 1 ? "y" : "ies"}.`);
            this.display();
          }),
      );
  }
}
