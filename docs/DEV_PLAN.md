# Dev plan: safety warnings

Builds on the Sync hook layer (PR #5).

## Goal

Two safety additions to the user experience:
1. **Confirm before switching "Protect locally edited files" off,** saying how many notes will be removed from this device now.
2. **Version guard:** on an Obsidian version sync-privacy wasn't verified on, a blocking device keeps Sync paused until the user confirms. A device without a block list only gets a warning.

Done when:
- the requirements are updated (FR-18 for the confirmation, a new FR-20 for the version guard, FR-17 for its status) and their tests pass;
- all other tests, the randomised runs and the real-Sync tests pass, including a real-Sync test of the guard and of the confirmation;
- the measurements equal those on `main`.

## Why

- **The protect switch:** switching it off deletes files right away, the most destructive action in the plugin. Templater confirms each dangerous setting with a plain warning, in `ConfirmDangerousSettingModal`.
- **The version guard:** the startup check (FR-16) only catches internals that are missing or changed shape. Sync's behaviour can change while its shape stays the same, for example the order of a step, or which deletions it pushes. Those are exactly what keeps blocked notes safe.

## Approach

- **Confirmation:**
  - An Obsidian `ConfirmationModal` (1.13+, the base of Templater's modal), titled in sentence case. The body says how many notes are removed now, and that later notes written here are removed once uploaded, while copies with edits the server never got stay.
  - "How many are removed now" is counted as the unprotected pass would: the blocked set computed as if unprotected (notes written here and uploaded become blocked too), present on the device, not held or pending, content on the server. The engine gives that list (`removableIfUnprotected()`); the hash check is shared with the removal pass, so the two can't disagree.
  - Buttons "Remove them" (destructive style; `setWarning` is deprecated) and "Cancel". Cancel leaves the toggle on: the declarative tab re-reads `getControlValue` on `update()`, as Templater does.
  - No confirmation is needed to switch protection back on.
- **Version guard:**
  - The verified versions: a constant next to the shape check in `src/sync/hooks.ts` (`VERIFIED_OBSIDIAN = ["1.15.1"]`), since it is about Sync's internals, plus versions the user accepted on this device.
  - The version comes from `apiVersion` (exported by `obsidian`) through the host's new `appVersion`, so the engine and tests don't import `obsidian`.
  - **It lives in `SyncHooks`, which owns pausing and fail-closed.** "Blocking device" there is `wantsFailClosed` (some feature needs Sync paused without the plugin). The guard holds while: hooked, version neither verified nor accepted, and fail-closed wanted.
    - `resume()` leaves Sync paused while the guard holds.
    - The `setPause` patch refuses a user's resume (Sync's own button, menu or CLI) while the guard holds: the choice is recorded as the user's, Sync stays paused, and the engine says where to resume. Otherwise Sync's own resume button would bypass the guard.
    - The hooks and features are installed as usual, so the status, the manifest and the confirmation all work while paused.
  - **The guard follows the block list at runtime:** setting a block list on an unverified version pauses Sync right away; emptying it lifts the guard. The rule is one predicate, so there is no separate state to get out of step.
  - **Accepting** ("Resume Sync on this version" in Status) records the version in local storage and resumes Sync with the user's own pause choice.
  - **Disabling the plugin while held** lets Sync run with the user's own pause choice (FR-15), as on any disable.
  - **A non-blocking device** gets a notice once per version: the last version warned about is kept in local storage.
  - **Local storage:** two new keys, `sync-privacy:acceptedVersions` (list) and `sync-privacy:versionWarned` (string). Missing means none, so the shape of existing data doesn't change and there is no migration (per DESIGN's versioning rules): an older plugin ignores them.
  - Status shows the version, whether it's verified or accepted, the verified versions, and whether the guard holds Sync.
- **Tests:**
  - Requirement tests fake the version through the harness's host: an unverified version stays paused until accepted, also against Sync's own resume; an accepted version persists across restarts; a non-blocking device keeps running and is warned once; the guard follows the block list; disabling while held runs Sync.
  - The confirmation count is a requirement test on the engine.
  - The general randomised run also restarts the blocking device on unverified versions, tries Sync's own resume while held, and accepts versions, under the same invariant (no remote deletion). It reports how many steps the guard held Sync, so a run that never exercised it shows.
  - Real Sync: a test replaces the running engine with one whose host reports an unverified version, checks Sync stays paused and nothing arrives, presses the settings button, and checks Sync resumes. Another test drives the protect toggle in the settings tab: Cancel keeps it on, "Remove them" switches it off.

## Steps

1. [x] Requirements: confirmation and version guard.
2. [x] Requirement tests (failing).
3. [x] Version guard in the hook layer, local storage keys, and the host's `appVersion`.
4. [x] Settings: version status and resume button.
5. [x] Confirmation modal for the protect switch.
6. [x] Real-Sync tests for both.
7. [ ] Verify: tests, randomised runs, real-Sync tests, measurements.
8. [ ] Docs, remove plan.
