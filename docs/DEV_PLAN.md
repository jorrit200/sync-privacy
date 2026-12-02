# Dev plan: lint and settings UI

## Goal

Adopt Obsidian's official lint rules and bring the settings tab up to the current standard. Behaviour is unchanged, apart from the settings tab showing status live (FR-17). Done when:
- `npm run lint` passes with `eslint-plugin-obsidianmd`;
- the requirement tests, the typecheck, the randomised runs and the real-Sync tests pass;
- the measurements equal those on `main`.

## Why

The official sample plugin, Tasks, Templater and Quick Switcher++ all lint with `eslint-plugin-obsidianmd`. It catches Obsidian-specific mistakes: UI text that isn't sentence case, listeners that aren't cleaned up, discouraged APIs. The settings tab also doesn't refresh while open: a copy can appear and the button stays disabled until the tab is reopened, which confused the user once already.

## Approach

- **Lint:**
  - Add ESLint with `eslint-plugin-obsidianmd` and `typescript-eslint` as devDependencies, configured like `obsidianmd/obsidian-sample-plugin`'s `eslint.config.mts`.
  - Add `npm run lint`, and fix what it reports. If a rule conflicts with a deliberate design (for example hooking internals), disable it on that line with a comment saying why.
  - ESLint 9, like the sample plugin: `eslint-plugin-import`, which `eslint-plugin-obsidianmd` depends on, doesn't support ESLint 10 yet.
  - **TypeScript 6.0 instead of 7.0.** typescript-eslint parses through TypeScript's compiler API and supports `typescript <6.1`. TypeScript 7.0 (the Go compiler) has no such API, so linting can't run on it. One compiler for typecheck and lint is simpler than TypeScript 7 for `tsc` next to an aliased 6.0 for ESLint. The project is small, so 7.0's speed doesn't matter, and 6.0 also brings back `tsserver` for editors.
- **Settings tab:**
  - Group the settings with `SettingGroup` (1.11+, below `minAppVersion` 1.15.1): blocking (tracked tags, block list, protect locally edited files), then status.
  - Sentence case everywhere, with short descriptions and bold for literal UI labels.
- **Live status:** the engine gets an `onChange(listener)` subscription, returning an unsubscribe function. It fires when the blocked set, the existing copies or the hook state change, debounced to at most once per 500 ms. The settings tab subscribes in `display()`, unsubscribes in `hide()`, and redraws only the status part, so a text field being typed in keeps its draft.
- **Notices:** status messages after Apply time out normally. Only failures use `new Notice(msg, 0)`.

## Steps

1. [ ] Add ESLint with the Obsidian rules and a lint script.
2. [ ] Fix the lint findings.
3. [ ] Engine change subscription, with tests.
4. [ ] Settings tab: groups, copy, live status.
5. [ ] Verify: tests, randomised runs, real-Sync tests, measurements.
6. [ ] Docs, remove plan.
