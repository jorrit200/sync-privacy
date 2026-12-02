# Design

How sync-privacy meets [the requirements](REQUIREMENTS.md).

## Layout

- `src/main.ts` only wires the plugin into Obsidian: the engine, the settings tab, the unload paths.
- `src/engine.ts`, `SyncPrivacy`: the core. It loads and saves both settings stores, handles settings from newer versions, owns the status and its listeners, and starts and stops the Sync hooks and the features. Everything Obsidian-specific comes in through a `Host`, so it runs against the real app and the test fakes alike.
- `src/sync/`: the only code that touches Sync's internals.
  - `hooks.ts`: the Sync types, the shape check and `SyncHooks`, which installs the hooks and runs the features (see Hooks).
  - `around.ts`: stacking-safe method patching.
- `src/features/tag-blocking/`: tag blocking, the first feature. `tag-blocking.ts` keeps the manifests, the blocked set, holds and pending paths, and removes unprotected copies. `manifest.ts` is the manifest format, `tags.ts` tag matching.
- `src/settings.ts` and `src/migrations/`: both settings stores, versioned as a whole for every feature. `src/settings-tab.ts`: the settings tab.
- `src/cli.ts`: the command line commands (see Command line).

## Manifests

Sync decides per file from the path alone, and note contents are end-to-end encrypted on the server. So a device can only skip a note if it already knows, before the note arrives, that the note carries a blocked tag. Manifests carry that knowledge.

- **One manifest per writer device**: `sync-privacy/<device id>.md`. The device id is random and kept in local storage. A writer only ever writes its own manifest. A shared file would let a writer that hasn't yet received a newly tagged note rewrite the list without it, and a blocking device would then download the note. With per-device files, a note is blocked when *any* manifest lists it. A stale writer can only keep a note blocked longer, never unblock it early.
- **Entries are dropped only on evidence**: the note was deleted or renamed away, or its metadata was read and lacks the tag. A note whose metadata isn't available yet keeps its entry. On rename, the tags carry over when the metadata cache hasn't moved the entry yet.
- **Format**: a note with one fenced `sync-privacy` code block, so Obsidian indexes neither the tags nor the paths in it. The block holds a version line (`v1` plus the encoded device name), then for each tracked tag a `#tag` line followed by the note paths as base64url of their UTF-8 bytes, sorted. Encoding keeps paths from being read at a glance. It isn't encryption. The file contains no timestamps, so rewriting an unchanged manifest changes nothing.
- **A blocking device keeps the last readable contents** of each other device's manifest in local storage. A corrupt manifest never shrinks the blocked set. A manifest deleted both locally and on the server (a retired device) does.

## Blocked set

On a device with a block list, the blocked set is every path listed under a block-listed tag (or a tag nested under one) in another device's manifest, **minus notes this device wrote itself**. A note counts as written here when this device's own manifest lists it under a block-listed tag, and it is either not on the server yet or Sync's server record says this device uploaded the latest version (`serverFiles[path].device`). Without the exemption, a note tagged on a blocking device could never be uploaded. Merely having a tagged copy isn't enough: a copy downloaded while the plugin was disabled would otherwise stay unblocked. This relies on devices having distinct Sync device names.

When local edits are **unprotected** (a per-device setting), a note written here is exempt only until the server has its latest version: Sync's `localFiles[path].hash` equals `serverFiles[path].hash`. Sync clears that local hash whenever the file changes, so an edit makes the note exempt again until it is uploaded.

A note written here and then deleted here stays allowed until Sync has pushed the deletion, so the deletion reaches the other devices. A blocked copy is never released this way, because Sync never pushes its deletion.

## Removing blocked notes

Deleting a blocked path locally is safe: Sync's filter rejects the path, so the deletion is never pushed, and the note stays blocked because another device's manifest still lists it.

- **The button** removes every blocked note present on the device, including edits made here that never reached the server.
- **Unprotected**, blocked notes present on the device are removed automatically: at start, when the setting is switched off, and whenever the blocked set changes, one pass at a time. A note is removed only when its content is on the server: its SHA-256 (the hash Sync uses) equals `serverFiles[path].hash` or `localFiles[path].synchash`, the content last exchanged with the server. Notes that are pending or held are skipped, and every check is repeated after hashing, since the file may have changed meanwhile. A copy with edits the server never got stays and is listed for the button.
- **Switching protection off asks first** (see Settings tab). The count it shows comes from `removableIfUnprotected()`: the blocked set computed as if unprotected, present here, neither held nor pending, content on the server. It uses the same server check as the removal pass, so the count matches what is removed.

## Hooks

`SyncHooks` (`src/sync/hooks.ts`) patches four methods of the Sync plugin instance. Features never patch Sync themselves; they register with the hooks:

| Hook | Does | Tag blocking's part |
|---|---|---|
| `filter._allowSyncFile` | Asks each feature's `allow(path, folder)`: `false` blocks the path, `undefined` has no opinion. Any `false` wins; otherwise Sync's own filter decides. | False for blocked paths, and for held or pending paths unless a download for that path is queued. Manifests always pass. |
| `_sync` (one Sync step) | Runs each feature's `beforeStep()`, the step, then each `afterStep()`. Sync runs another step when its own step or any `afterStep()` asks. | Before: moves queued manifest downloads to the front, drops cached filter results for held and pending paths, releases holds. After: re-reads manifests whose server record changed, recomputes the blocked set, re-filters if it changed. |
| `saveData` | While any feature's `needsFailClosed()` is true, the saved `pause` is always true. | Needs fail-closed while the block list is set. |
| `setPause` | Records the user's own pause choice in local storage. While the version guard holds, a resume is refused: Sync stays paused. | |

A feature also gives `release()`, called inside the final `changeFilter` when the plugin is disabled, to drop everything it blocks. The hooks also own finding Sync, the shape check, waiting for `dataLoaded`, and pausing and resuming Sync (see Fail closed).

**The patches stack with other plugins'.** They are installed with `around` (`src/sync/around.ts`), modelled on `monkey-around`, which Tag Wrangler and many other plugins use. Each patch wraps the method that is there when it is installed. Unloading removes a patch that is still outermost; a patch another plugin has wrapped since becomes a pass-through instead, so the other plugin's patch keeps working, and it takes itself out once it is outermost again. Sync's own methods return only when every patch is gone. Two differences from `monkey-around` keep the filter path short: an inherited method is captured once at install time instead of being looked up on the prototype on every call, and wrappers don't inherit the wrapped function's properties.

The filter path allocates nothing: the hooks walk the features that have an `allow` with an index loop.

**All changes to the blocked set go through Sync's own `changeFilter`**, through `SyncHooks.refilter(fn)`. It queues newly allowed files for download at the front of the queue. Otherwise Sync's next step would find a remote file that is missing locally and now allowed, treat it as a local deletion and delete it on the server. Holds and pending paths only ever keep local changes back, so releasing them needs no re-queueing.

## Order of manifest and note

- **Receiving device**: queued manifest downloads are moved to the front before every step, and the blocked set is recomputed right after each step. A manifest that arrives together with the notes it lists is therefore always applied first.
- **Writer device**: a note that newly carries a tracked tag is held (filtered out) until Sync has uploaded the device's manifest listing it. "Uploaded" means Sync's server record of the manifest changed since it was written and matches the local hash. Any modified markdown file is also pending (filtered out) until its metadata has been evaluated, at most 2 s. That way a note created with a tag can't be uploaded before it is listed.

## Fail closed

- **Startup**: while blocking is active, Sync's saved state always says paused. On startup Sync (a core plugin) therefore stays paused until sync-privacy has loaded, waited for Sync to load its saved state (`dataLoaded`), installed its hooks and read the manifests. Only then does it resume Sync, unless the user had paused it. If the plugin is missing or crashed, Sync simply stays paused.
- **Unexpected internals**: if any hooked internal is missing or has the wrong type, no hooks are installed and a blocking device keeps Sync paused. The notice names what is missing.
- **Per-device settings from a newer version**: no hooks are installed and Sync is paused, whether or not the device blocks (see Settings).
- **Version guard**: `VERIFIED_OBSIDIAN` in `src/sync/hooks.ts` lists the Obsidian versions sync-privacy was verified on. The shape check can't see changes in Sync's behaviour, such as the order of a step or which deletions it pushes. The guard holds while the hooks are installed, the running version (`apiVersion`, through the host's `appVersion`) is neither verified nor accepted on this device, and a feature needs fail-closed (a blocking device).
  - While it holds, `resume()` leaves Sync paused, and the `setPause` patch turns a user's resume (Sync's button, menu or CLI) into a recorded choice plus a notice. The hooks and features run as usual, so status, manifests and settings work.
  - It is one predicate, re-applied (`applyVersionGuard()`) after the block list changes: setting a block list on an unverified version pauses Sync right away, emptying it resumes Sync with the user's choice.
  - **Resume Sync on this version** adds the version to the accepted list in local storage and resumes Sync with the user's own pause choice.
  - A device that blocks nothing gets a notice once per version, remembered in local storage.
  - Disabling the plugin while held restores the user's pause choice, so Sync catches up as on any disable.
- **Unload**: when a plugin is disabled or uninstalled, Obsidian removes it from `enabledPlugins` before unloading it, but not on reload or quit. On a disable, sync-privacy re-allows everything through `changeFilter`, so Sync downloads the blocked notes, and saves the real pause state. On any other unload it pauses Sync in memory before removing its hooks.

## Settings

- **Synced**, in the plugin's `data.json`: the tracked tags.
- **Local storage** (per vault and device): the block list, whether local edits are protected, the device id, the user's pause choice, the last readable manifests, the Obsidian versions accepted here, and the last unverified version a non-blocking device warned about.

`src/settings.ts` owns both shapes, their defaults and their versions.

### Versions and migrations

- **Both stores carry a version**: `version` in `data.json`, `sync-privacy:version` in local storage. Missing means version 0, the first, unversioned shape.
- **New keys** with a default for "missing" don't change the shape of what is stored, so they need no migration: an older version ignores them. The version keys (`acceptedVersions`, `versionWarned`) were added this way.
- **Migrations:** one file per migration in `src/migrations/`, each `{to, description, migrate}`, with its own test in `test/migrations/`. `src/migrations/index.ts` lists them in order, and the current version is the number of migrations. A migration keeps the meaning of the settings and the keys it doesn't know.
- **Load:** migrate what was stored, then fill in defaults for missing keys. Unknown keys are kept. Migrating first means a migration sees exactly what was stored, not defaults of a later shape.
  - Loading `data.json` never writes it. Its migrations run again on every load until the next save writes the current version, so an update doesn't make every device rewrite the file and sync it to the others.
  - Loading local storage writes only its version key.
- **Save:** read `data.json` again, migrate it, overwrite only the keys this device changed, and write the result with the current version. Settings Sync brought in the meantime and keys this version doesn't know survive. Loads and saves are queued, so they never interleave. Obsidian's API has no compare-and-swap, so a change written by Sync between that read and the write can still be lost; the window is one read and one write.
- **External changes:** Obsidian calls `onExternalSettingsChange` when `data.json` changes on disk. The engine loads and migrates it again (`reloadSettings`) and applies changed tracked tags by rebuilding its manifest. An unreadable file, for example half-written, is ignored; the complete write triggers another call.
- **`data.json` from a newer version** (a higher version, or one that isn't a number): read as far as understood, never written. The user is told once in a notice, and the settings tab locks the tracked tags with the reason. A save re-reads the file first, so it also writes nothing when a newer file arrived after loading.
- **Local storage from a newer version:** fail closed, as with unexpected Sync internals. A newer version may keep the block list elsewhere, and reading only today's keys could then show an empty block list and download blocked notes. No hooks are installed, Sync is paused, nothing is read from or written to local storage, and the notice and Status say why.
- **For future versions:** an older device reads `trackedTags` from newer settings. Keep it a list of tags to track: a newer version that drops or renames it would make older writers rebuild their manifests without those tags, unblocking the notes elsewhere.

### Settings tab

The settings tab (`src/settings-tab.ts`) uses Obsidian's declarative settings API (`getSettingDefinitions()`, 1.13+), so its settings appear in the settings search:

- **Protect locally edited files** is a `toggle` control. The tab's `getControlValue`/`setControlValue` map it to the engine, since the value is in local storage, not `data.json`.
  - Switching it off opens `ConfirmUnprotectModal` (`src/confirm-unprotect-modal.ts`), an Obsidian `ConfirmationModal` modelled on Templater's `ConfirmDangerousSettingModal`. It says how many notes are removed right away, and what happens to notes written later. **Remove them** applies it; **Cancel** leaves it on. The tab calls `update()` right after opening the modal, so the toggle shows on until confirmed, and again after confirming. Switching it on needs no confirmation.
- **Tracked tags and the block list** are `render` rows: a text field and an **Apply** button. A text being typed is kept on the tab, not only in the DOM, so a re-render doesn't lose it.
  - Each row also subscribes to status: while its settings come from a newer version, its field and button are disabled and the reason shows under it. The protect toggle shows a notice instead of changing.
- **Status rows update live.** The engine's `onChange(listener)` calls its listeners when `status()` changes, at most once per 500 ms. Each status row subscribes in its `render` callback, updates its own DOM in place, and returns the unsubscribe as the row's cleanup. Obsidian runs that cleanup when the row is re-rendered, the tab is switched or the settings are closed. The tab never calls `update()` for status, because that re-renders every `render` row, including a text field being typed in.
- **Notices**: confirmations after **Apply** time out. The engine's own notices are failures, so they stay until clicked.

Tracked tags and the block list apply on a button, not per keystroke: an intermediate value while typing would unblock notes.

## Command line

`src/cli.ts` registers three commands with Obsidian's `registerCliHandler` (1.12.2+), modelled on QuickAdd's `registerQuickAddCliHandlers.ts`:

- `sync-privacy` and `sync-privacy:status`: `engine.status()` plus `pluginVersion`, the manifest's version.
- `sync-privacy:remove-copies`: `engine.removeExistingCopies()`, the same as the settings button, with the removed paths under `removed`. While the hooks aren't active it fails with the reason (not started yet, unexpected Sync internals, per-device settings from a newer version), so a script can tell "nothing to remove" from "couldn't check".

Details:
- **Answers** are JSON, `{ok, command, …}`. A handler that throws answers `{ok: false, command, error}` instead, so a script always gets JSON.
- **The engine is read from the plugin on every call**, never captured at registration, so a command never acts on an engine that has been replaced or unloaded.
- **They're registered in `onload`.** The handlers read nothing until called. Obsidian queues command line calls until layout ready, and removes a plugin's handlers when it unloads, so a reload registers them again. If `registerCliHandler` is missing, nothing is registered.
- **No commands change settings.** A script or a typo could otherwise unblock notes, switch off protection or lift the version guard. Removing copies is safe to script: it deletes only local copies that Sync's filter keeps from being pushed (see Removing blocked notes).
- `cli.ts` imports only types from `obsidian`, so it runs under `node:test`.

## Testing

- `test/sync/` tests `around` (stacking, removal in every order) and `SyncHooks` against the fake Sync, including another plugin's patches made after ours that must keep working when sync-privacy unloads.
- `test/fake-sync.ts` models Sync's client loop as it is in Obsidian 1.15.1: pending downloads first, then remote deletion of files missing locally, then uploads, smallest first. Like the real client, it records `synchash` on upload and download and keeps its local file records across restarts. `test/fake-sync.test.ts` checks that the fake reproduces the behaviours the design depends on, including the remote-delete trap.
- `test/requirements.test.ts` covers FR-1 to FR-21 with several fake devices sharing one fake server. FR-21 registers the commands on a fake `registerCliHandler` and runs them. Each device's host reports an Obsidian version, so the version guard is tested without importing `obsidian`.
- `test/cli.test.ts` covers the command line module on its own: no `registerCliHandler`, errors turned into answers, a replaced engine.
- `test/settings.test.ts` covers loading, saving and versions of both stores; `test/migrations/` has one test per migration.
- `scripts/fuzz.ts` (`npm run fuzz`) runs random operations across three fake devices and checks the safety invariants after every step: no note is ever deleted on the server, no tagged version reaches the blocking device, and nothing written on the blocking device is lost. The general run also restarts the blocking device on unverified versions, tries Sync's own resume while held, and accepts versions; it reports how many steps the guard held Sync.
- `scripts/test-sync.ts` runs the same kinds of scenario against real Obsidian Sync, using two open vaults and a throwaway remote vault. It reads the status and removes copies through the command line (`obsidian vault=<v> sync-privacy:status`), and drives everything else through `eval`. Its polling treats errors as "not yet", since the commands are briefly missing while the plugin reloads. It also checks settings saves, external changes and newer settings through the real `loadData`/`saveData`. The version guard is tested by replacing the running engine with one whose host reports an unverified version, then resuming through the settings tab; the protect confirmation by driving the toggle and the modal in the settings tab, which may open in a window of its own.
