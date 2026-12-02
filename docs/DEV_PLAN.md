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
- **Lint findings:**
  - `no-floating-promises` flags every `test()` and `describe()` from `node:test`. Mark those as known-safe calls in the rule's options (`allowForKnownSafeCalls`) instead of putting `void` in front of each, so a real missing `await` in a test body is still caught.
  - `prefer-window-timers` is off for `src/engine.ts`: the engine has no DOM, runs under Node in the tests, and its timers belong to no window. The rule stays on for `main.ts`.
  - Sync's hooked methods are typed as function properties and called with Sync as `this` explicitly, so the hooks become arrow functions without `const self = this`.
  - The manifest description drops the word "Obsidian", as the store requires: "the core Sync plugin" instead of "Obsidian Sync".
- **Settings tab: the declarative API.** The lint showed that `PluginSettingTab.display()` is deprecated since 1.13, in favour of `getSettingDefinitions()`. That's the current standard, and `minAppVersion` is 1.15.1, so the tab returns definitions instead of building DOM in `display()`, and `SettingGroup` isn't used directly. As a bonus, its settings appear in Obsidian's settings search.
  - The tab moves to `src/settings-tab.ts`, so `main.ts` keeps only the plugin lifecycle, as the sample plugin's `AGENTS.md` advises.
  - Groups: **Blocking** (tracked tags, block list, protect locally edited files), then **Status** (Sync hooks, blocked notes, manifests, blocked notes still on this device).
  - Tracked tags and the block list are `render` rows (a text field plus **Apply**), since they apply on a button, not per keystroke. Their drafts live on the tab, not in the DOM.
  - **Protect locally edited files** is a declarative `toggle` control. The tab's `getControlValue`/`setControlValue` map its key to the engine, since the value is in local storage, not `data.json`.
  - Sentence case everywhere, short descriptions, bold for literal UI labels. The button that removes local copies uses `setDestructive()`, which replaces the deprecated `setWarning()`.
- **Live status:** the engine gets an `onChange(listener)` subscription, returning an unsubscribe function. It fires when the status (blocked set, existing copies, hook state, manifest times) changes, at most once per 500 ms. Each status row subscribes in its `render` callback and returns the unsubscribe as the row's cleanup. Obsidian (1.15.1) runs those cleanups when the tab is switched, the modal is closed, or the row is re-rendered, so subscriptions can't leak. The rows update their own DOM in place. `update()`, which re-renders every `render` row even while its text field has focus, is never called for status, so a draft being typed is kept.
- **Notices:** status messages after Apply time out normally. Only failures use `new Notice(msg, 0)`.

## Steps

1. [x] Add ESLint with the Obsidian rules and a lint script.
2. [x] Fix the lint findings, except those in the settings tab, which step 4 rewrites.
3. [x] Engine change subscription, with tests.
4. [x] Settings tab: declarative definitions, groups, copy, live status. Lint passes from here.
5. [ ] Verify: tests, randomised runs, real-Sync tests, measurements.
6. [ ] Docs, remove plan.
