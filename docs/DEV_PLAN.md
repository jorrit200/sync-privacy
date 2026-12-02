# Dev plan: CLI commands

## Goal

Make sync-privacy scriptable through the official `obsidian` CLI, with `registerCliHandler` (Obsidian 1.12.2+):
- `sync-privacy`, or `sync-privacy:status`: the status as JSON;
- `sync-privacy:remove-copies`: removes the existing copies, and returns the removed paths.

The real-Sync tests use these commands instead of reaching into the engine through `eval`, wherever a command exists. Done when:
- the requirement (an FR for CLI access) and its tests pass;
- all other tests, the randomised runs and the real-Sync tests pass;
- the measurements equal those on `main`.

## Why

- **Scriptable status:** the user drives Obsidian from the terminal and launchers. Status and cleanup should be available there without `eval`.
- **Tests against the public surface:** the real-Sync tests currently depend on engine internals through `eval`.
- **Established practice:** QuickAdd's `src/cli/registerQuickAddCliHandlers.ts`. It checks that `registerCliHandler` exists, names commands `<plugin-id>:<action>`, and always returns JSON `{ok, …}`, with errors caught and returned rather than thrown.

## Approach

- **`src/cli.ts`:** registers the commands at layout ready.
  - If `registerCliHandler` is missing, it's skipped with a console message.
  - Each handler returns `JSON.stringify({ok: true, command, ...})`, or `{ok: false, command, error}`.
- **Flags:**
  - `remove-copies` takes no flags.
  - `status` returns everything in `engine.status()`, plus `version` and `appVersion`.
- **Commands that change settings are out of scope.** The block list stays a deliberate, in-app action.
- **Tests:**
  - Unit tests with a fake `registerCliHandler`: registration, JSON shape, and errors turned into `ok: false`.
  - The real-Sync tests switch to `obsidian vault=<v> sync-privacy:status` and `sync-privacy:remove-copies` where possible.

## Steps

1. [ ] Requirement for CLI access, and its tests (failing).
2. [ ] `src/cli.ts`, wired into `main.ts`.
3. [ ] Real-Sync tests use the commands.
4. [ ] Verify: tests, randomised runs, real-Sync tests, measurements.
5. [ ] Docs (README: CLI usage), remove plan.
