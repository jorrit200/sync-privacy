# sync-privacy

An Obsidian plugin that adds privacy controls on top of [Obsidian Sync](https://obsidian.md/sync).

**Tag-based blocking**: a device can refuse to download notes that carry certain tags, while your other devices sync them as usual. For example, keep `#personal` notes off a work laptop.

> sync-privacy relies on undocumented internals of Obsidian Sync, verified on Obsidian 1.15.1. It checks them at startup, and on other Obsidian versions keeps Sync paused on a blocking device until you resume it. Try it on a throwaway vault first.
>
> This is a community plugin. It isn't made or endorsed by Obsidian.

## How it works

1. **Tracked tags** (for example `personal`) are set once and synced to all devices. Every device running the plugin keeps a **manifest**, a note in `sync-privacy/`, listing its notes that carry a tracked tag or a tag nested under one (`#personal/health`).
2. **Block list**: on the device that should not get those notes, set the tags to block. This setting is per device and never synced.
3. The blocking device downloads the manifests before anything else. Sync then skips the listed notes: they stay on the server and on your other devices.

Note paths in the manifests are base64-encoded, so they aren't readable at a glance. This is a privacy courtesy, not security:

- the blocking device can still see the names of blocked notes, for example in Sync's own file history;
- it can see links to them from notes it does receive.

If note titles are sensitive too, use a separate vault.

## Install

**Install it on every device that writes notes**, including phones. A note tagged on a device without the plugin is never listed, so a blocking device downloads it.

- **BRAT:** install the [BRAT](https://obsidian.md/plugins?id=obsidian42-brat) plugin, choose **Add beta plugin** and enter `jorrit200/sync-privacy`.
- **Manually:** download `main.js` and `manifest.json` from the [latest release](https://github.com/jorrit200/sync-privacy/releases/latest) into `<vault>/.obsidian/plugins/sync-privacy/`.
- **From source:**

  ```sh
  npm install
  npm run build
  mkdir -p "<vault>/.obsidian/plugins/sync-privacy"
  cp dist/main.js dist/manifest.json "<vault>/.obsidian/plugins/sync-privacy/"
  ```

Then enable **Sync Privacy** under Settings → Community plugins.

The plugin uses only APIs that exist on mobile, but it has been tested on desktop only so far.

## What it changes

- **Network:** none of its own. It only changes what Obsidian Sync downloads and uploads.
- **Obsidian Sync:** it patches Sync's internal file filter so blocked notes are skipped, and pauses Sync on a blocking device until the plugin has loaded. If Sync's internals look different than expected, it does nothing and keeps Sync paused on a blocking device.
- **Files in your vault:**
  - each device writes its own manifest note to `sync-privacy/`, which syncs like any note;
  - it deletes notes only on a blocking device, and only there: blocked copies when you press **Remove local copies** or run `sync-privacy:remove-copies`, and blocked notes the server already has when **Protect locally edited files** is off. It never deletes anything on the server or on your other devices.
- **Settings:** tracked tags are synced in the plugin's `data.json`. The block list and protection are stored per device in Obsidian's local storage and never synced.

## Use

In Settings → Sync Privacy, under **Blocking**:

- **Tracked tags**: for example `personal`. Press **Apply**.
- **Block on this device**: only on the device that should not receive those notes. Press **Apply**.
  - On a new device, set the block list *before* connecting it to Sync. Otherwise Sync may download everything first.
- **Protect locally edited files** (on by default, per device):
  - **On:** notes you write or edit on this device stay here, even with a blocked tag.
  - **Off:** this device keeps no blocked notes. Notes written here are uploaded first, then removed locally once the server has their latest version. Blocked copies from before are removed too. A copy with edits the server never got is kept and listed under Status.
  - Switching it off asks first, and says how many notes are removed right away.

**Status** updates live while the settings are open:

- **Sync hooks**: whether the plugin is active, or why not.
- **Obsidian version**: whether sync-privacy was verified on it. On an unverified version, a blocking device shows **Resume Sync on this version** here (see below).
- **Blocked notes**: how many notes are blocked on this device.
- **Manifests**: when this device last read or wrote one, and the path of its own.
- **Blocked notes still on this device**: blocked notes that were here from before. These local copies are frozen: neither updated nor uploaded. **Remove local copies** deletes only these copies, including any edits made here.

The settings also show up in Obsidian's settings search.

### Command line

The same status, and removing the blocked notes still on a device, work through Obsidian's command line (`obsidian`, Obsidian 1.12.2+). Always name the vault:

```sh
obsidian vault=<vault> sync-privacy:status        # or just sync-privacy
obsidian vault=<vault> sync-privacy:remove-copies
```

Both answer with JSON. `ok` says whether the command succeeded; `error` says why when it didn't.

- **`sync-privacy:status`**: everything under **Status**, plus `pluginVersion`. For example `hooked`, `blockedCount`, `existingCopies` (the paths), `protectLocal`, `obsidianVersion`, `versionHold`.
- **`sync-privacy:remove-copies`**: does what **Remove local copies** does, and lists the removed paths under `removed`. It fails, removing nothing, while the Sync hooks aren't active.

Settings can't be changed from the command line. Changing the block list, the tracked tags or protection, or resuming Sync on an unverified version, stays a deliberate action in the settings.

What to expect:

- **Tagging a note** lists it in that device's manifest within a second. The note itself is uploaded only after the manifest.
- **Removing a tag, or removing a tag from the block list**, makes the blocking device download the note.
- **Notes you write on the blocking device** itself sync normally, even with a blocked tag, while local edits are protected. Unprotected, they disappear from it moments after they're uploaded and another device has listed them.
- **Sync on a blocking device starts paused** and resumes once the plugin has loaded. If the plugin is missing or Sync looks different after an Obsidian update, Sync stays paused, so nothing is downloaded or deleted. Disabling the plugin in settings downloads the blocked notes and turns this off.
- **On an Obsidian version sync-privacy wasn't verified on**, Sync on a blocking device stays paused, including against Sync's own resume button, until you choose **Resume Sync on this version** under Status. Sync can behave differently on a new version without looking different, and that behaviour keeps blocked notes safe. The choice is kept for that version on that device. A device that blocks nothing runs as usual and shows a notice once per version.
- **Settings saved by a newer version of the plugin** are used but not changed. Tracked tags saved by a newer version on another device are locked until you update the plugin here. If this device's own settings come from a newer version, for example after downgrading, blocking is off and Sync stays paused until you update.

## Limits

- **A note is blocked from the moment it carries the tag.** If you create a note, it syncs, and you tag it later, the blocking device keeps the version it already has. That copy then shows up as an existing copy you can remove.
- **Devices need distinct Sync device names** (Settings → Sync → Device name). They're used to recognise notes written on the blocking device itself.
- **Block a tracked tag or a parent of one.** Blocking `personal/health` while tracking `personal` blocks nothing, because the manifest only knows `personal`.
- **Retired devices:** a device you stop using keeps its manifest. Its notes stay blocked until you delete `sync-privacy/<id>.md`.

## Development

```sh
npm test            # unit and requirement tests against a fake Obsidian and fake Sync
npm run fuzz        # randomised safety runs across fake devices; ends with "failures 0"
npm run typecheck
npm run lint        # ESLint with Obsidian's official rules (eslint-plugin-obsidianmd)
npm run measure     # NFR measurements
npm run build       # dist/main.js
npm run test:sync   # end-to-end against real Obsidian Sync (see below)
```

`npm run test:sync` needs two vaults open in Obsidian, connected to the same **throwaway** remote vault, with community plugins enabled and the plugin installed. They are named by `SP_HOME_VAULT` and `SP_WORK_VAULT` (default `sp-test-home` and `sp-test-work`). The test installs the current build into both, reloads the plugin, and writes notes under `sp-e2e/`.

### Releasing

```sh
npm version <x.y.z>       # updates package.json, manifest.json and versions.json, commits and tags
git push --follow-tags
```

The tag starts the release workflow: it checks the tag matches the manifest, runs the checks, builds, attests `main.js` and `manifest.json`, and creates a draft release. Publish the draft on GitHub.

See [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) and [docs/DESIGN.md](docs/DESIGN.md).
