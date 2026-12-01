# Dev plan: first draft

## Goal

A working plugin that meets FR-1 to FR-17 against the fake Sync (`npm test` all green), measurements for NFR-1 to NFR-4 (`npm run measure`), and a real-Sync test (`npm run test:sync`) that runs two throwaway vaults on one machine against a throwaway remote vault.

## Why

The safety requirements (FR-13, FR-14) are the point of the project: a mistake there deletes notes on every device. The fake Sync reproduces the real remote-delete behaviour, so the dangerous sequences can be tested quickly and repeatedly. The real-Sync test then checks that the fake matches the real thing.

## Design decisions

- **One manifest per writer device** (`sync-privacy/<device id>.md`), not one shared file. With a shared file, a writer that has not yet received a newly tagged note would rewrite the manifest without it, and a blocking device would download the note. With per-device files, a note is blocked when *any* manifest lists it, so a stale writer can only keep a note blocked longer, never unblock it early. FR-1, FR-3 and FR-8 change accordingly.
- **A writer only drops an entry on evidence**: the note was deleted or renamed, or its metadata was parsed and lacks the tag. A note whose metadata isn't parsed yet keeps its previous entry. This covers startup while the metadata cache is still catching up.
- **Manifest format**: a fenced `sync-privacy` code block, so Obsidian doesn't index the tags or paths in it. A version line, then `#tag` header lines, each followed by base64url (UTF-8) note paths, sorted. No timestamps, so rewriting an unchanged manifest is a no-op.
- **Blocked set** on a device = paths listed under a block-listed tag in any *other* device's manifest, minus notes this device wrote itself: listed in its own manifest under a block-listed tag *and* either not on the server yet or last uploaded by this device (`serverFiles[path].device`). Otherwise a note tagged on a blocking device could never be uploaded. Having a tagged copy isn't enough: the real-Sync test showed that a copy downloaded while the plugin was disabled would then stay unblocked after re-enabling. Exempting by uploader assumes devices have distinct Sync device names.
- **Hooks** on the Sync instance (all instance properties, restored on unload):
  - `filter._allowSyncFile`: false for blocked and held paths, else the original.
  - `_sync`: before each step, move pending manifest downloads to the front of `newServerFiles` (FR-8); after each step, reload changed manifests and release holds.
  - `saveData`: while blocking is active, the persisted `pause` is always true (FR-13). The plugin un-pauses in memory after its hooks are in place, restoring the user's own pause choice (kept in local storage).
- **Every change to the blocked or held sets goes through `changeFilter`**, so newly allowed files are queued for download before Sync's remote-delete pass ever sees them (FR-10, FR-14).
- **Holds (FR-9)**: a note that newly gains a tracked tag is held (filtered out) until the device's own manifest has been uploaded, detected as Sync's local and server hashes of the manifest being equal. A modified markdown file is also held until its metadata has been evaluated, so a note created with a tag can't slip out before it is listed.
- **Unload vs disable**: Obsidian removes a plugin from `enabledPlugins` before unloading it when the user disables or uninstalls it, and not on reload or quit. On a user disable the plugin re-allows everything through `changeFilter` and restores the real pause state (FR-15). On any other unload it pauses Sync in memory before removing its hooks, so Sync never runs unfiltered.
- **Blocking devices keep the last good parse** of each manifest in local storage; a corrupt manifest never shrinks the blocked set. A deleted manifest (a retired device) does.
- **Local state** (local storage, per vault and device): device id, block list, the user's pause choice, last good manifests. **Synced settings** (`data.json`): tracked tags only.

## Steps

1. [x] Update requirements FR-1, FR-3, FR-8 and FR-3's test for per-device manifests.
2. [x] Fake: ignore fenced code blocks when parsing tags; add `vault.adapter` and `createFolder`.
3. [x] `src/tags.ts`: tag normalisation and matching.
4. [x] `src/manifest.ts`: encode, decode, serialise, parse.
5. [x] `src/engine.ts`: manifest upkeep, blocking hooks, manifest priority, fail-closed pause, status (FR-1 to FR-17). One commit: the parts only work together. The fake Sync now keeps a local edit when the server version is unchanged, as the real one does ("Rejected server change"); without that it overwrote held notes.
   - Holds are released without `changeFilter`: they only ever held local changes back, so there is nothing to re-download.
   - On rename, a note's tags carry over when the metadata cache hasn't moved its entry yet.
6. [x] `src/main.ts` and settings tab. Tracked tags and block list apply on a button, not per keystroke: an intermediate value would unblock notes.
7. [x] `npm run measure` for NFR-1 to NFR-4.
8. [ ] Real-Sync test: two throwaway vaults, a throwaway remote vault, driven through the Obsidian CLI.
   - The engine waits for Sync's `dataLoaded`: Sync loads its saved state at layout ready and would overwrite the resumed pause.
   - Exempt own notes by uploader, not by having a tagged copy (see design decisions). Fake test first.
9. README and design doc; remove this plan.
