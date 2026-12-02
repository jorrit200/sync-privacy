/**
 * Commands for Obsidian's command line (`obsidian sync-privacy:status`),
 * modelled on QuickAdd's: every command answers with JSON `{ok, command, …}`,
 * and a failure is returned as `{ok: false, command, error}`, never thrown.
 *
 * Only reading the status and removing existing copies. Changing settings
 * (block list, tracked tags, protection, accepting a version) stays a
 * deliberate action in the settings tab.
 */

import type { CliData, CliFlags, CliHandler } from "obsidian";
import type { Status, SyncPrivacy } from "./engine.ts";

export const CLI_COMMANDS = {
  default: "sync-privacy",
  status: "sync-privacy:status",
  removeCopies: "sync-privacy:remove-copies",
} as const;

/** What the commands need from the plugin. The engine is read on every call: it may be replaced. */
export interface CliPlugin {
  readonly engine: Pick<SyncPrivacy, "status" | "removeExistingCopies">;
  manifest: { version: string };
  registerCliHandler?: (command: string, description: string, flags: CliFlags | null, handler: CliHandler) => void;
}

type Answer = { ok: boolean; [key: string]: unknown };

/** Registers the commands. False, registering nothing, when this Obsidian has no `registerCliHandler`. */
export function registerCli(plugin: CliPlugin): boolean {
  if (typeof plugin.registerCliHandler !== "function") {
    console.debug("sync-privacy: this Obsidian has no command line handlers; skipping the commands.");
    return false;
  }
  const register = (command: string, description: string, run: (params: CliData) => Answer | Promise<Answer>) =>
    plugin.registerCliHandler!.call(plugin, command, description, null, async (params: CliData) => {
      try {
        const { ok, ...rest } = await run(params);
        return JSON.stringify({ ok, command, ...rest }, null, 2);
      } catch (e) {
        return JSON.stringify({ ok: false, command, error: e instanceof Error ? e.message : String(e) }, null, 2);
      }
    });

  const status = (): Answer => ({ ok: true, pluginVersion: plugin.manifest.version, ...plugin.engine.status() });
  register(CLI_COMMANDS.default, "Show the status as JSON (same as sync-privacy:status)", status);
  register(CLI_COMMANDS.status, "Show the status as JSON: hooks, Obsidian version, blocked notes, existing copies", status);
  register(
    CLI_COMMANDS.removeCopies,
    "Remove blocked notes still on this device, only here (including edits made here), and list them",
    async () => {
      const engine = plugin.engine;
      const s = engine.status();
      if (!s.hooked) return { ok: false, error: inactive(s) };
      return { ok: true, removed: await engine.removeExistingCopies() };
    },
  );
  return true;
}

/** Why the hooks aren't active, for a failed command. */
function inactive(s: Status): string {
  if (s.localSettingsNewer)
    return "Sync hooks aren't active: this device's settings were saved by a newer version of sync-privacy. Update it.";
  if (s.problems.length) return `Sync hooks aren't active: Obsidian Sync doesn't look as expected (${s.problems.join(", ")}).`;
  return "Sync hooks aren't active yet.";
}
