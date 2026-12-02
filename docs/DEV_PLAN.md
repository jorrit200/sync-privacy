# Dev plan: CLI commands

## Goal

Make sync-privacy scriptable through the official `obsidian` CLI, with `registerCliHandler` (Obsidian 1.12.2+, below `minAppVersion` 1.15.1):
- `sync-privacy`, or `sync-privacy:status`: the status as JSON;
- `sync-privacy:remove-copies`: removes the existing copies (FR-11), and returns the removed paths.

A new requirement, FR-21, covers this. The real-Sync tests use these commands instead of reaching into the engine through `eval`, wherever a command covers what they need. Done when:
- FR-21's tests pass;
- all other tests, the randomised runs, lint and the real-Sync tests pass;
- the measurements equal those on `main`.

## Why

- **Scriptable status:** the user drives Obsidian from the terminal and launchers. Status and cleanup should be available there without `eval`.
- **Tests against the public surface:** the real-Sync tests currently depend on engine internals through `eval`.
- **Established practice:** QuickAdd's `src/cli/registerQuickAddCliHandlers.ts`. It checks that `registerCliHandler` exists, names commands `<plugin-id>:<action>`, and always returns JSON `{ok, command, …}`, with errors caught and returned rather than thrown.
- **Only reading and removing copies.** Commands that change settings (block list, tracked tags, protection, accepting a version) stay deliberate in-app actions: a script or a typo shouldn't unblock notes, switch off protection or lift the version guard. Removing copies is safe to script: it deletes only local copies that Sync's filter keeps from being pushed (FR-14), the same as the settings button.

## Approach

Checked against the code after the earlier phases:
- `engine.status()` already has everything the settings tab shows, including the Obsidian version and the version guard (FR-20) and whether either settings store is from a newer version (FR-19). So `status` adds only `pluginVersion` (the manifest's) to it; there is no separate `appVersion`.
- The settings tab is declarative and keeps its own logic; the CLI uses only the engine (`status()`, `removeExistingCopies()`), like the tab does.
- Nothing in `src/sync/` changes.

Design:
- **`src/cli.ts`, `registerCli(plugin)`:** registers `sync-privacy`, `sync-privacy:status` and `sync-privacy:remove-copies`, none with flags.
  - If `registerCliHandler` is missing, nothing is registered and it returns false, with a console message.
  - Each handler returns `JSON.stringify({ok: true, command, ...})`, or `{ok: false, command, error}` when it throws.
  - It imports only types from `obsidian`, so it runs under `node:test`.
- **The engine is read from the plugin on every call,** not captured at registration. The real-Sync version guard test replaces `plugin.engine`, and a handler must never act on an engine that was unloaded.
- **Registered in `onload`, not at layout ready.** The handlers have no dependency on the vault: they read the engine when called. Obsidian queues CLI calls until layout ready itself, and removes plugin handlers on unload (`Plugin.registerCliHandler` registers the cleanup), so a reload registers them again without a clash.
- **`remove-copies` fails when the hooks aren't active** (not started yet, unexpected Sync internals, per-device settings from a newer version): `{ok: false, error}` naming why, instead of `ok: true` with nothing removed. A script can tell "nothing to remove" from "couldn't check".
- **Tests:**
  - Requirement tests for FR-21 in `test/requirements.test.ts`, through a fake `registerCliHandler` on harness devices: the JSON shape, the status matching the engine's, removal locally only, the failure when hooks aren't active, and that only these three commands exist.
  - Unit tests in `test/cli.test.ts`: no `registerCliHandler`, thrown errors turned into `ok: false`, the engine read on every call.
  - The real-Sync tests read status and remove copies with `obsidian vault=<v> sync-privacy:status` and `sync-privacy:remove-copies`. Their `until` keeps polling through errors until it times out, since a command is briefly not found while the plugin reloads.

## Steps

1. [x] FR-21 in the requirements.
2. [x] Requirement tests for FR-21 (failing).
3. [x] `src/cli.ts` and its unit tests.
4. [ ] Wire it into `main.ts`.
5. [ ] Real-Sync tests use the commands.
6. [ ] Verify: tests, lint, randomised runs, real-Sync tests, measurements.
7. [ ] Docs (README: CLI usage; DESIGN: layout and CLI), remove plan.
