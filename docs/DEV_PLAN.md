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
- **Load:** merge the defaults under the loaded data, then migrate. Unknown keys are kept, so a newer plugin's settings survive an older one.
- **Data from a newer plugin version** (version higher than this one knows): read what's understood, never write `data.json`, and say so once in a notice and in the settings tab.
- **Save:** read `data.json`, apply only the keys this device changed, and write the result. Changes made elsewhere since the last load are kept. `onExternalSettingsChange` re-runs load and migration.
- **One file and one test per migration:** `src/migrations/`.
- **Requirements:** add an FR for versioned settings, covering migration on load, a newer version not being overwritten, and partial saves.

## Steps

0. [x] Randomised safety runs as `npm run fuzz` (`scripts/fuzz.ts`), so every phase can run them.
1. [ ] Requirement for versioned settings.
2. [ ] Requirement tests (failing).
3. [ ] `src/settings.ts` with shapes, defaults and the migration runner; the first migrations.
4. [ ] Engine and plugin use it for load, save and external changes.
5. [ ] Newer-version handling: read-only, plus a notice.
6. [ ] Verify: tests, randomised runs, real-Sync tests, measurements.
7. [ ] Docs, remove plan.
