# Requirements

sync-privacy is an Obsidian plugin that adds privacy controls on top of [Obsidian Sync](https://obsidian.md/sync). Its first feature is **tag-based blocking**: a device can refuse to download notes that carry certain tags, while the other devices sync those notes as usual.

## External constraints

- Obsidian Sync is a core plugin with no public API. Its file filter, download queue and pause state are internals of the Obsidian app, and sync-privacy must hook into them as they are. They can change with any Obsidian release.
- Sync's filter decides per file from the **path alone**. Note contents are end-to-end encrypted on the server, so a device cannot see a note's tags before downloading it. Which notes carry which tags must therefore reach the device separately, ahead of the notes.
- When Sync sees a remote file that is missing locally and allowed by its filter, it treats it as deleted locally and deletes it on the server. A device that skipped a note and later allows it without telling Sync properly destroys that note on every device.
- Obsidian loads core plugins (Sync) before community plugins (sync-privacy).

## Terms

- **Writer device:** any device with sync-privacy installed. It keeps the manifest up to date.
- **Blocking device:** a device whose local block list is not empty.
- **Manifest:** a writer device's list of the notes carrying tracked tags. Each writer device has its own.
- **Tracked tags:** the tags listed in the manifests. A vault-wide setting, synced like any plugin setting.
- **Block list:** the tags a device refuses to download. Per device, never synced.
- **Blocked note:** on a given device, a note that another device's manifest lists under a tag on this device's block list, unless this device wrote it (FR-18).
- A note **carries** tag `t` when its frontmatter `tags` or its body contains `t` or a nested tag under it (`#t/sub`). Matching is case-insensitive, like Obsidian's.

## Functional requirements

### Manifest

- **FR-1 Manifest.** Each writer device keeps its own manifest file in the vault. For each tracked tag it lists the notes that carry it on that device. Manifests are synced by Sync like any other note.
- **FR-2 Kept current.** When a note gains or loses a tracked tag, is renamed or moved, or is deleted, the manifest on that writer device reflects it (NFR-1). Changing the tracked tags rebuilds the manifest.
- **FR-3 No lost entries.** A writer device only ever writes its own manifest, so writers never overwrite each other's entries, and a note listed in any manifest stays blocked even when another writer has not yet seen its tag. A writer drops an entry only when the note was deleted or renamed, or its metadata was read and lacks the tag.
- **FR-4 Not plainly readable.** Note paths in the manifest are not readable by a person glancing at the file. This is a courtesy against accidental reading, not encryption: no key is involved and no secrecy is claimed.
- **FR-5 Rebuild from scratch.** A writer device rebuilds its own manifest from the vault when it is missing, corrupt or in an older format. A blocking device never treats a corrupt manifest as empty: it keeps that manifest's last readable contents.

### Blocking

- **FR-6 Local block list.** Each device has its own block list, edited in the plugin's settings. It is stored outside the synced plugin settings, so changing it on one device never changes it on another.
- **FR-7 No download.** A blocking device does not download a blocked note: not when it is new, not when it changes remotely, not on a first sync of the vault.
- **FR-8 Manifests first.** On a blocking device, pending remote manifest updates are downloaded before any other pending download.
- **FR-9 Manifest before note.** On a writer device, a note that newly carries a tracked tag (by edit, creation or rename) is not uploaded until that device's manifest including it has been uploaded.
- **FR-10 Unblocking downloads.** When a note stops being blocked on a device (the tag is removed, the tracked tags or the block list change), that device downloads it. It is never deleted remotely as a result.
- **FR-11 Existing copies stay.** While local edits are protected (FR-18), a note that is already on a device when it becomes blocked is left in place. sync-privacy lists such notes in its settings and can remove the local copies. Removing a local copy never deletes the note remotely.
- **FR-12 Non-blocking devices unaffected.** On a device with an empty block list, Sync downloads, uploads and deletes exactly as it would without sync-privacy, apart from FR-9's upload order.
- **FR-18 Protect locally edited files.** A per-device setting, on by default, stored like the block list (FR-6).
  - **On:** a note written here is not blocked on this device: one whose latest version is not on the server yet, or was uploaded from this device. It uploads and syncs normally.
  - **Off:** a note written here is exempt only until the server has this device's latest version of it. After that it is blocked like any other note.
  - **Off:** a blocked note present on the device is removed locally, without being deleted remotely (FR-14). A local copy whose content the server never received is never removed automatically: it stays, listed as in FR-11.
  - Switching the setting off applies it right away, after the user confirms. The confirmation says how many notes are removed from this device right away. Switching it on needs no confirmation.

### Safety

- **FR-13 Fail closed.** On a blocking device, Sync never runs without sync-privacy's filter in place: not before sync-privacy has loaded at startup, not after a crash, not after the plugin is disabled or uninstalled. In those cases Sync stays paused, and the user is told why when sync-privacy is present.
- **FR-14 No remote deletion.** sync-privacy never causes Sync to delete a blocked note on the server, under any sequence of block list, tracked tag, manifest or plugin state changes.
- **FR-15 Clean disable.** Disabling sync-privacy on a blocking device, or emptying its block list, lets Sync download the previously blocked notes (FR-10), after which Sync runs without sync-privacy.
- **FR-16 Compatibility check.** At load, sync-privacy checks that the Sync internals it hooks have the shape it expects. If they don't, it installs no hooks, keeps Sync paused on a blocking device, and shows a notice naming what is missing.
- **FR-20 Version guard.** sync-privacy lists the Obsidian versions it was verified on. On any other version:
  - a blocking device installs its hooks but keeps Sync paused, and tells the user, until the user accepts the version in the settings. Resuming Sync by other means, such as Sync's own resume button, doesn't bypass it.
  - an accepted version is kept on that device and needs no confirmation again.
  - a device without a block list runs as usual and tells the user once per version.
  - setting a block list on an unverified version pauses Sync right away; emptying it lets Sync run.

### Settings

- **FR-19 Versioned settings.** The synced plugin settings and the per-device settings each carry a version.
  - Settings saved by an older version of sync-privacy are migrated when loaded and keep their meaning.
  - Synced settings from a newer version are read as far as they are understood and never overwritten. The user is told, and can't change them until sync-privacy is updated.
  - Per-device settings from a newer version are not trusted: as in FR-16, no hooks are installed, Sync stays paused, and the user is told why.
  - Saving the synced settings changes only the settings changed on this device. Settings changed on another device since, and settings this version doesn't know, are kept.
  - Synced settings that change on disk, for example brought by Sync, apply without a restart.

### Status

- **FR-17 Status.** The settings tab shows: whether the hooks are active, the number of notes blocked on this device, the existing copies of FR-11, whether local edits are protected (FR-18), when this device last read or wrote a manifest, and the Obsidian version with whether it is verified, accepted or holding Sync paused (FR-20).
- **FR-21 Command line.** The status (FR-17) and removing existing copies (FR-11) are available through Obsidian's command line (`obsidian`), as JSON.
  - Every command answers with whether it succeeded, and why not when it didn't. Removing copies fails, removing nothing, while the hooks aren't active.
  - Nothing that changes settings is available there: the block list, tracked tags, protection of local edits and accepting a version stay actions in the settings tab.

## Non-functional requirements

| ID | Requirement | Importance | Target | Expected (first draft) | Measured by |
|---|---|---|---|---|---|
| NFR-1 | Manifest update latency after a tag change, writer device | must | ≤ 2 s | ~1 s (metadata cache settle plus debounce) | `npm run measure` (manifest) |
| NFR-2 | Filter overhead per path checked by Sync | must | ≤ 20 µs median | < 5 µs (set lookup) | `npm run measure` (filter) |
| NFR-3 | Full manifest rebuild, 10 000 notes | should | ≤ 500 ms | ~200 ms | `npm run measure` (rebuild) |
| NFR-4 | Manifest size, 10 000 notes of which 1 000 tracked | should | ≤ 100 KB | ~50 KB | `npm run measure` (size) |
| NFR-5 | Time from Obsidian start until Sync resumes on a blocking device | should | ≤ 2 s after layout ready | ~1 s | manual, Sync log timestamps |
| NFR-6 | Platforms | desktop: must; mobile: should | desktop and mobile | desktop verified | manual |
| NFR-7 | Runtime dependencies | should | none | none | `package.json` |
| NFR-8 | Supported versions | must | current Obsidian with Sync | verified: Obsidian 1.15.1 (`VERIFIED_OBSIDIAN`, FR-20) | real-Sync tests (`npm run test:sync`) |
