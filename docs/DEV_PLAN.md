# Dev plan: settings versioning

## Goal

Give both stores of settings, the synced `data.json` and the per-device local storage, a version and explicit migrations, and make saving `data.json` safe against concurrent changes from Sync. Behaviour is unchanged for current settings. Done when:
- `npm run fuzz` reports no failures;
- new requirement tests for versioning pass, along with all existing tests, the randomised runs and the real-Sync tests;
- the measurements equal those on `main`.

## Why

More privacy features are planned, and they'll add settings. Without a version, the shape can't be changed safely later. Two concerns:
- **Concurrent changes:** `data.json` is synced. A device with an older or newer plugin version may write it, and `saveData` rewrites the whole file.
- **Established practice:** QuickAdd keeps one migration and one test per file and merges with `data.json` before writing. Tasks and Templater migrate on load and keep old defaults. Templater tells the user when a migration reset a safety-related setting.

## Approach

- **`src/settings.ts`** owns both shapes, the defaults and `migrate*` functions:
  - Synced settings get a `version` field. Missing means version 0, which is today's shape, and migrates to 1 by adding the version.
  - Local storage gets a `sync-privacy:version` key, migrated the same way. Today's keys stay where they are.
- **Load:** migrate the loaded data, then merge the defaults under it. Unknown keys are kept, so a newer plugin's settings survive an older one.
  - Migrating first means a migration sees exactly what was stored. With defaults merged first, a migration that renames a key would find the new key already filled with its default.
  - Loading never writes. Migrations are pure functions of the stored data and run again on every load until the next save writes the current version. Writing on load would make every device rewrite `data.json` after an update, each write synced to the others.
- **Synced settings from a newer plugin version** (version higher than this one knows, or not a number): read what's understood, never write `data.json`, and say so once in a notice and in the settings tab. Tracked tags can't be changed until the plugin is updated.
- **Local storage from a newer plugin version:** fail closed, like FR-16. A newer version may keep the block list elsewhere, so an older one reading only today's keys could see an empty block list and download blocked notes. sync-privacy installs no hooks, keeps Sync paused, writes nothing to local storage, and says why in a notice and under Status.
- **Save:** read `data.json`, migrate it, apply only the keys this device changed, and write the result with the current version. Changes made elsewhere since the last load are kept. Saves are queued, so two never interleave. If the file on disk turns out to be from a newer version, nothing is written and the settings become read-only.
- **External changes:** `onExternalSettingsChange` re-runs load and migration through the engine, which applies changed tracked tags (rebuilding the manifest) without a restart.
- **One file per migration** in `src/migrations/`, each a `{to, description, migrate}` object; the runner sets the version after each. One test per migration in `test/migrations/`, mirroring `src/migrations/`; `npm test` picks up `test/**/*.test.ts`.
- **Local keys and their defaults** move to `src/settings.ts` too, so the engine reads one typed object instead of six keys.
- **Requirements:** add FR-19 for versioned settings, covering migration on load, newer settings not being overwritten, partial saves and external changes.
- **Real-Sync test:** the test vaults don't sync plugin settings, and their Sync settings stay as they are. The end-to-end test instead checks the real `loadData`/`saveData` plumbing: a save writes the version and keeps unknown keys, and an edit of `data.json` followed by `onExternalSettingsChange` applies the new tracked tags.

## Steps

0. [x] Randomised safety runs as `npm run fuzz` (`scripts/fuzz.ts`), so every phase can run them.
1. [x] Requirement for versioned settings.
2. [ ] Requirement tests (failing).
3. [ ] `src/settings.ts` with shapes, defaults and the migration runner; the first migrations.
4. [ ] Engine and plugin use it for load, save and external changes.
5. [ ] Newer-version handling: synced settings read-only, local storage fails closed, each with a notice.
6. [ ] Settings tab shows read-only tracked tags and the reason.
7. [ ] Real-Sync test for saving and external changes.
8. [ ] Verify: tests, randomised runs, real-Sync tests, measurements.
9. [ ] Docs, remove plan.
