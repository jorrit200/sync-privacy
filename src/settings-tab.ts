import {
  type App,
  type ButtonComponent,
  Notice,
  type Plugin,
  PluginSettingTab,
  type Setting,
  type SettingDefinitionItem,
  type TextComponent,
} from "obsidian";
import { ConfirmUnprotectModal } from "./confirm-unprotect-modal.ts";
import type { Status, SyncPrivacy } from "./engine.ts";

const PROTECT_LOCAL = "protectLocal";

const splitTags = (s: string) => s.split(/[,\s]+/).filter(Boolean);

const NEWER_SYNCED = "These settings were saved by a newer version of this plugin. Update it on this device to change them.";
const NEWER_LOCAL = "This device's settings were saved by a newer version of this plugin. Update it to change them.";

/** A description with literal UI labels in bold: `**Apply**`. */
function desc(text: string): DocumentFragment {
  return createFragment((f) =>
    text.split(/\*\*(.+?)\*\*/).forEach((part, i) => (i % 2 ? f.createEl("strong", { text: part }) : f.appendText(part))),
  );
}

/**
 * Declarative settings. Status rows subscribe to the engine while rendered and
 * update in place; Obsidian runs their cleanup (the unsubscribe) when the row,
 * the tab or the settings window goes away.
 */
export class SyncPrivacySettingTab extends PluginSettingTab {
  private plugin: Plugin & { engine: SyncPrivacy };
  /** Tag lists typed but not applied yet, kept across re-renders. Null shows the current value. */
  private drafts: { tracked: string | null; block: string | null } = { tracked: null, block: null };

  constructor(app: App, plugin: Plugin & { engine: SyncPrivacy }) {
    super(app, plugin);
    this.plugin = plugin;
  }

  private get engine(): SyncPrivacy {
    return this.plugin.engine;
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        type: "group",
        heading: "Blocking",
        items: [
          {
            name: "Tracked tags",
            desc: desc(
              "Notes with these tags, or tags nested under them, are listed in this device's manifest. Synced to all devices. Takes effect on **Apply**.",
            ),
            render: (setting) =>
              this.tagList(setting, "tracked", "personal, health", false, (s) => (s.settingsReadOnly ? NEWER_SYNCED : null), async (tags) => {
                await this.engine.setTrackedTags(tags);
                const now = this.engine.status().trackedTags;
                new Notice(now.length ? `Tracking ${now.join(", ")}.` : "No tags tracked.");
                return now;
              }),
          },
          {
            name: "Block on this device",
            desc: desc(
              "Notes listed under these tags aren't downloaded to this device. Only this device, never synced. " +
                "While set, Sync starts paused and resumes once this plugin has loaded. Takes effect on **Apply**.",
            ),
            render: (setting) =>
              this.tagList(setting, "block", "personal", true, (s) => (s.localSettingsNewer ? NEWER_LOCAL : null), async (tags) => {
                await this.engine.setBlockList(tags);
                const now = this.engine.status().blockList;
                new Notice(now.length ? `Blocking ${now.join(", ")} on this device.` : "Nothing blocked on this device.");
                return now;
              }),
          },
          {
            name: "Protect locally edited files",
            desc:
              "On: notes written or edited here stay, even with a blocked tag. " +
              "Off: blocked notes are removed from this device once the server has their latest version, including ones edited here. " +
              "Only this device, never synced.",
            control: { type: "toggle", key: PROTECT_LOCAL },
          },
        ],
      },
      {
        type: "group",
        heading: "Status",
        items: [
          {
            name: "Sync hooks",
            render: (setting) =>
              this.live((s) => {
                const text = s.hooked
                  ? "Active."
                  : s.localSettingsNewer
                    ? "Not active: this device's settings were saved by a newer version of this plugin. Sync stays paused until it's updated."
                    : s.problems.length
                    ? `Not active: Obsidian Sync doesn't look as expected (${s.problems.join(", ")}).`
                    : "Not active yet.";
                setting.setDesc(text);
                setting.descEl.toggleClass("mod-warning", !s.hooked);
              }),
          },
          {
            name: "Obsidian version",
            render: (setting) => {
              let button: ButtonComponent | undefined;
              setting.addButton((b) => {
                button = b
                  .setButtonText("Resume Sync on this version")
                  .setCta()
                  .onClick(async () => {
                    await this.engine.acceptVersion();
                    new Notice(`Sync resumed on Obsidian ${this.engine.status().obsidianVersion}.`);
                  });
              });
              return this.live((s) => {
                const v = s.obsidianVersion;
                const verified = `Verified: ${s.verifiedVersions.join(", ")}.`;
                setting.setDesc(
                  s.versionVerified
                    ? `${v}, verified.`
                    : s.versionAccepted
                      ? `${v}: not verified, accepted on this device. ${verified}`
                      : s.versionHold
                        ? desc(
                            `${v}: not verified. ${verified} Sync may behave differently on it, so Sync stays paused on this device. ` +
                              "**Resume Sync on this version** resumes it, here and after restarts.",
                          )
                        : `${v}: not verified. ${verified} This device blocks nothing, so Sync runs as usual.`,
                );
                setting.descEl.toggleClass("mod-warning", s.versionHold);
                button?.buttonEl.toggle(s.versionHold);
              });
            },
          },
          {
            name: "Blocked notes",
            render: (setting) =>
              this.live((s) => {
                setting.setDesc(s.blockedCount === 1 ? "1 note is blocked on this device." : `${s.blockedCount} notes are blocked on this device.`);
              }),
          },
          {
            name: "Manifests",
            render: (setting) =>
              this.live((s) => {
                const when = s.manifestUpdated ? new Date(s.manifestUpdated).toLocaleString() : "never";
                setting.setDesc(`Last read or written: ${when}. This device's manifest: ${s.manifestPath}.`);
              }),
          },
          {
            name: "Blocked notes still on this device",
            render: (setting) => {
              let button: ButtonComponent | undefined;
              setting.addButton((b) => {
                button = b
                  .setButtonText("Remove local copies")
                  .setDestructive()
                  .onClick(async () => {
                    const removed = await this.engine.removeExistingCopies();
                    new Notice(removed.length === 1 ? "Removed 1 local copy." : `Removed ${removed.length} local copies.`);
                  });
              });
              return this.live((s) => {
                const n = s.existingCopies.length;
                setting.setDesc(
                  n
                    ? desc(
                        `${n}: ${s.existingCopies.join(", ")}. They're neither updated nor uploaded. ` +
                          "**Remove local copies** deletes only the copies on this device, including edits made here that never reached the server.",
                      )
                    : "None.",
                );
                button?.setDisabled(!n);
              });
            },
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    return key === PROTECT_LOCAL ? this.engine.status().protectLocal : super.getControlValue(key);
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (key !== PROTECT_LOCAL) return super.setControlValue(key, value);
    if (this.engine.status().localSettingsNewer) {
      new Notice(NEWER_LOCAL);
      return;
    }
    if (value === true) {
      await this.engine.setProtectLocal(true);
      new Notice("Notes edited on this device stay here.");
      return;
    }
    // Switching off removes notes right away: confirm first, and show the toggle on until then.
    const removable = await this.engine.removableIfUnprotected();
    new ConfirmUnprotectModal(this.app, removable.length, async () => {
      await this.engine.setProtectLocal(false);
      this.update();
      new Notice("Blocked notes are removed from this device once the server has them.");
    }).open();
    this.update();
  }

  hide(): void {
    this.drafts = { tracked: null, block: null };
    super.hide();
  }

  /** Shows the status now and on every change. Returns the unsubscribe, for use as a render cleanup. */
  private live(show: (s: Status) => void): () => void {
    show(this.engine.status());
    return this.engine.onChange(show);
  }

  /**
   * A tag list applied on a button, not per keystroke: an intermediate value
   * while typing would unblock notes. While `locked` gives a reason, the list
   * can't be changed and shows the reason. Returns the unsubscribe from status.
   */
  private tagList(
    setting: Setting,
    draft: "tracked" | "block",
    placeholder: string,
    cta: boolean,
    locked: (s: Status) => string | null,
    apply: (tags: string[]) => Promise<string[]>,
  ): () => void {
    const current = (s: Status) => (draft === "tracked" ? s.trackedTags : s.blockList).join(", ");
    let text!: TextComponent;
    let button!: ButtonComponent;
    setting.addText((t) => {
      text = t
        .setPlaceholder(placeholder)
        .setValue(this.drafts[draft] ?? current(this.engine.status()))
        .onChange((v) => {
          this.drafts[draft] = v;
        });
    });
    setting.addButton((b) => {
      button = b.setButtonText("Apply").onClick(async () => {
        const applied = await apply(splitTags(text.getValue()));
        this.drafts[draft] = null;
        text.setValue(applied.join(", "));
      });
      if (cta) b.setCta();
    });
    const warning = setting.descEl.createDiv({ cls: "mod-warning" });
    return this.live((s) => {
      const reason = locked(s);
      text.setDisabled(reason !== null);
      button.setDisabled(reason !== null);
      warning.setText(reason ?? "");
      warning.toggle(reason !== null);
      if (reason !== null) {
        this.drafts[draft] = null;
        text.setValue(current(s));
      }
    });
  }
}
