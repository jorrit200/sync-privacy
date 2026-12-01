# Dev plan: unprotected local edits

## Goal

A per-device setting, **Protect locally edited files**, on by default. Switched off, the device keeps no blocked notes at all: not copies from elsewhere, and not notes written or edited on the device itself once they're safely on the server. Adds FR-18 and adjusts the blocked-note term, FR-11 and FR-17.

Done when the requirement tests pass (including new FR-18 tests), the real-Sync tests pass with a new case for it, and the NFR measurements are no worse than on `main`.

## Why

With protection on (the current behaviour), a blocking device keeps two kinds of tagged notes: copies that were there before they became blocked, and notes written there, which must stay exempt so they can upload. Someone who wants a device entirely free of a tag needs both gone, without the deletion ever reaching the server.

## Approach

- **Setting:** local storage `sync-privacy:protectLocal`, default true. Per device, never synced, like the block list.
- **Blocked set, protection off:** a note written here (the current exemption) stays exempt only until the server has this device's latest version: Sync's `localFiles[p].hash` equals `serverFiles[p].hash`. Sync clears `localFiles[p].hash` when a file changes, so an edit makes the note exempt again until it's uploaded. As now, a note is only ever blocked when another device's manifest lists it. This means another writer device has it, and FR-10 can unblock it later through the manifests.
- **Automatic removal, protection off:** a blocked note present locally is deleted, but only when its content is on the server. Its content hash (the same SHA-256 Sync uses) must equal `serverFiles[p].hash` or `localFiles[p].synchash`, the content last exchanged with the server. A copy with local edits the server never got stays and is listed as an existing copy, so the button can still remove it. Removal deletes only blocked paths, so Sync's filter keeps the deletion local, exactly like the button.
- **When removal runs:** at start, when the setting is switched off, and whenever the blocked set changes (which includes an own note becoming uploaded). Never concurrently.
- **Hashing** goes through a new `Host.hashFile(path)`, so the engine stays testable: SHA-256 of the file's bytes via `crypto.subtle` in the plugin, the fake's own hash in tests.
- **Fake Sync:** keeps `synchash` in `localFiles`, set on upload and download like the real client.

## Steps

1. [ ] Requirements: FR-18, blocked-note term, FR-11, FR-17.
2. [ ] Requirement tests for FR-18 (failing).
3. [ ] Fake Sync keeps `synchash`.
4. [ ] Engine: `protectLocal` setting, `Host.hashFile`, blocked-set rule.
5. [ ] Engine: automatic removal.
6. [ ] Settings tab: the checkbox.
7. [ ] Real-Sync test for protection off.
8. [ ] Measurements, docs, remove plan.
