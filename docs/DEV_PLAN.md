# Dev plan: release prep

## Goal

Make the repo ready to go public and to cut a first GitHub release that installs through BRAT, manually, and later from the Obsidian community directory. Done means: the repo meets Obsidian's developer policies and submission requirements, a pushed tag builds and drafts a release with the right assets, and the README tells users how to install it and what the plugin does to their vault and to Sync.

No functional requirement changes.

## Why

- Obsidian requires a LICENSE file, a release whose tag equals `manifest.version` with `main.js` and `manifest.json` attached, and a description following its rules (at most 250 characters, ends with a period, no "Obsidian" since the directory implies it, which `eslint-plugin-obsidianmd` checks).
- `versions.json` lets Obsidian offer an older compatible release to users on an older app once `minAppVersion` moves.
- Releases should be built by CI from the tagged commit, not from a local tree. The official workflow also attests the files, which the community directory recommends.
- The policies require disclosures in the README. The plugin uses no network itself, but it changes how Obsidian Sync behaves, deletes local copies on request, and relies on undocumented internals. Users should read that before installing, and the README must not suggest the plugin is made by Obsidian.

## Decisions

- **Version 1.0.0.** The behaviour is covered by requirement tests, randomised runs and end-to-end tests against real Sync. The version guard covers the risk of Obsidian updates, so it doesn't need a 0.x number.
- **License MIT**, as `package.json` already says.
- **Version bumps** through `npm version <x.y.z>`: a `version` script updates `manifest.json` and `versions.json` together with `package.json`, as in the sample plugin. The tag has no `v` prefix (`.npmrc` `tag-version-prefix=""`), because Obsidian looks up the release by the exact manifest version.
- **Release workflow** based on Obsidian's official one: triggered by a tag, runs `npm ci`, the tests, lint and the build, checks the tag equals the manifest version, attests `dist/main.js` and `dist/manifest.json`, and creates a draft release with them. Publishing the draft stays a manual step.
- **Mobile stays enabled** (`isDesktopOnly: false`): the plugin uses only Web APIs. It hasn't run on a phone yet; the README says so and the BRAT beta is where to check.

## Steps

- [x] add MIT license
- [x] follow Obsidian's description rules in the manifest
- [x] add versions.json and an npm version hook that keeps manifest and versions.json in step
- [x] set version 1.0.0
- [x] add a tag-triggered release workflow
- [x] document installing from releases and BRAT, and the disclosures
- [x] verify: tests, lint, typecheck, build, workflow syntax
- [ ] remove dev plan
