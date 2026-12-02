# Dev plan: safety warnings

## Goal

Two safety additions to the user experience:
1. **Confirm before switching "Protect locally edited files" off,** saying how many notes will be removed from this device now.
2. **Version guard:** after an Obsidian update to a version sync-privacy wasn't verified on, a blocking device keeps Sync paused until the user confirms. A device without a block list only gets a warning.

Done when:
- the requirements are updated (FR-16 and FR-18, or a new FR) and their tests pass;
- all other tests, the randomised runs and the real-Sync tests pass;
- the measurements equal those on `main`.

## Why

- **The protect switch:** switching it off deletes files right away, the most destructive action in the plugin. Templater confirms each dangerous setting with a plain warning, in `ConfirmDangerousSettingModal`.
- **The version guard:** the startup check (FR-16) only catches internals that are missing or changed shape. Sync's behaviour can change while its shape stays the same, for example the order of a step, or which deletions it pushes. Those are exactly what keeps blocked notes safe.

## Approach

- **Confirmation:**
  - A modal titled in sentence case. The body says how many notes are removed now (blocked notes present whose content is on the server), and that later notes written here are removed once uploaded.
  - Buttons "Remove them" (warning style) and "Cancel". Cancel leaves the toggle on.
  - No confirmation is needed to switch protection back on.
- **Version guard:**
  - The verified versions: a constant in the code (`VERIFIED_OBSIDIAN = ["1.15.1"]`), plus versions the user accepted on this device, kept in local storage.
  - Read the version from `apiVersion` (exported by `obsidian`).
  - **Unverified version on a blocking device:** install the hooks as usual, then don't resume Sync. Show a persistent notice, and a status line in the settings tab with a "Resume Sync on this version" button. The button records the version and resumes.
  - **Unverified version on a non-blocking device:** a one-time notice only.
  - Also show the verified versions in the status.
- **Tests:**
  - Fake `apiVersion` through the host, so the engine doesn't import it.
  - Requirement tests: an unverified version stays paused until accepted; an accepted version persists across restarts; a non-blocking device keeps running.

## Steps

1. [ ] Requirements: confirmation and version guard.
2. [ ] Requirement tests (failing).
3. [ ] Version guard in the engine or hook layer, and the host's `appVersion`.
4. [ ] Settings: version status and resume button.
5. [ ] Confirmation modal for the protect switch.
6. [ ] Verify: tests, randomised runs, real-Sync tests, measurements.
7. [ ] Docs, remove plan.
