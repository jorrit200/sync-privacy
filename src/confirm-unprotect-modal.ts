import { type App, ConfirmationModal } from "obsidian";

/**
 * Asks before local edits stop being protected, the most destructive switch in
 * the plugin: it removes notes from this device right away. Modelled on
 * Templater's `ConfirmDangerousSettingModal`.
 */
export class ConfirmUnprotectModal extends ConfirmationModal {
  constructor(app: App, removedNow: number, onConfirm: () => Promise<void>) {
    super(app);
    this.setTitle("Stop protecting local edits?");
    this.contentEl.createEl("p", {
      cls: removedNow ? "mod-warning" : undefined,
      text:
        removedNow === 0
          ? "No blocked notes are removed from this device right now."
          : `${removedNow === 1 ? "1 blocked note is" : `${removedNow} blocked notes are`} removed from this device right away. ` +
            "They stay on the server and on your other devices.",
    });
    this.contentEl.createEl("p", {
      text:
        "From then on, blocked notes written or edited here are removed once the server has their latest version. " +
        "Copies with edits the server never got stay, and are listed under Status.",
    });
    this.contentEl.createEl("p", { text: "This setting is stored on this device only." });
    this.addButton((b) =>
      b
        .setButtonText(removedNow ? "Remove them" : "Stop protecting")
        .setDestructive()
        .onClick(onConfirm),
    );
    this.addCancelButton();
  }
}
