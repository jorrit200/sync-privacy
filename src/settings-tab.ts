import { type App, type ButtonComponent, Notice, type Plugin, PluginSettingTab, type Setting, type SettingDefinitionItem } from "obsidian";
import type { Status, SyncPrivacy } from "./engine.ts";

const PROTECT_LOCAL = "protectLocal";

const splitTags = (s: string) => s.split(/[,\s]+/).filter(Boolean);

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
              this.tagList(setting, "tracked", "personal, health", false, async (tags) => {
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
              this.tagList(setting, "block", "personal", true, async (tags) => {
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
                  : s.problems.length
                    ? `Not active: Obsidian Sync doesn't look as expected (${s.problems.join(", ")}).`
                    : "Not active yet.";
                setting.setDesc(text);
                setting.descEl.toggleClass("mod-warning", !s.hooked);
              }),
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
    const protect = value === true;
    await this.engine.setProtectLocal(protect);
    new Notice(protect ? "Notes edited on this device stay here." : "Blocked notes are removed from this device once the server has them.");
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
   * while typing would unblock notes.
   */
  private tagList(
    setting: Setting,
    draft: "tracked" | "block",
    placeholder: string,
    cta: boolean,
    apply: (tags: string[]) => Promise<string[]>,
  ): void {
    const current = () => (draft === "tracked" ? this.engine.status().trackedTags : this.engine.status().blockList).join(", ");
    setting.addText((t) => {
      t.setPlaceholder(placeholder)
        .setValue(this.drafts[draft] ?? current())
        .onChange((v) => {
          this.drafts[draft] = v;
        });
      setting.addButton((b) => {
        b.setButtonText("Apply").onClick(async () => {
          const applied = await apply(splitTags(t.getValue()));
          this.drafts[draft] = null;
          t.setValue(applied.join(", "));
        });
        if (cta) b.setCta();
      });
    });
  }
}
