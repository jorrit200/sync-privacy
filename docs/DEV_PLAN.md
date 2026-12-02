# Dev plan: Sync hook layer

## Goal

Move every patch of Obsidian Sync into one module that features plug into, and make the patches stack safely with other plugins'. Tag blocking becomes the first feature using it. Behaviour is unchanged. Done when:
- all requirement tests, the randomised runs and the real-Sync tests pass unchanged;
- new unit tests cover the hook layer;
- the measurements equal those on `main`; NFR-2 (filter time per path) must not get worse.

## Why

More privacy features are planned. Today the tag-blocking engine owns the Sync hooks directly, so a second feature would have to share them by hand.

The hooks also replace instance properties and restore saved originals on unload. If another plugin patches the same method after us, our restore removes its patch too. Tag Wrangler and many others avoid this with the `monkey-around` technique: each patch wraps the current method, and removing a patch leaves the patches stacked after it working.

## Approach

- **`src/sync/around.ts`:** a small stacking-safe `around(obj, {method(old) { return wrapper }})` that returns an uninstaller, modelled on `monkey-around` (MIT, by pjeby; credit it in a comment). Implementing it keeps NFR-7 at "no runtime dependencies".
  - Each patch wraps the method that is there when it is installed.
  - Removing a patch whose wrapper is still outermost puts back what it wrapped. Removing one that another patch has wrapped since turns it into a pass-through, which takes itself out of the chain once it is outermost again. The original returns only when every patch is gone.
  - Differs from `monkey-around` where the hot filter path benefits: an inherited method is captured once at install time instead of being looked up on the prototype on every call (removal still deletes the own property, uncovering the inherited one), and wrappers don't copy the wrapped function's properties. Sync's methods carry none.
  - Unit tests: stacking order, removing in any order, removing after another patch was added on top, inherited methods.
- **`src/sync/hooks.ts`, a `SyncHooks` class.** It owns everything Sync-specific:
  - the Sync types and the shape check (`checkSync`);
  - finding Sync, and waiting for `dataLoaded`;
  - the four patches (`filter._allowSyncFile`, `_sync`, `saveData`, `setPause`), installed with `around`;
  - the user's pause choice (local storage), internal pauses, and the saved-paused state while any feature needs fail-closed;
  - `refilter(fn)`, the only way features change the filter: it runs `fn` inside Sync's `changeFilter` and says whether files were re-queued;
  - pausing Sync without hooks, when the plugin can't run safely.
- **What a feature registers with it** (all optional):
  - `allow(path, folder)`: `false` blocks, `undefined` has no opinion. Any `false` wins, otherwise Sync's own filter decides.
  - `beforeStep()` and `afterStep()`. The step is requeued if Sync's step or any `afterStep` asks.
  - `needsFailClosed()`: whether Sync must stay paused without the plugin.
  - `release()`: on a user disable, inside the final `changeFilter`, drop everything blocked.
- **Layout**, checked against the code after the settings-versioning phase:
  - `src/sync/`: `around.ts` and `hooks.ts` (the Sync types, `checkSync`, `SyncHooks`).
  - `src/features/tag-blocking/`: `tag-blocking.ts` (the `TagBlocking` feature: manifests, the blocked set, holds and pending paths, removing unprotected copies), plus `manifest.ts` and `tags.ts`.
  - `src/engine.ts` stays the plugin core, `SyncPrivacy`: it loads and saves both settings stores, handles settings from newer versions, owns the status and its listeners, creates `SyncHooks` and the features, and keeps its public API. `main.ts`, the settings tab, the test harness and `test:sync` keep using it unchanged.
  - Deviation from the first version of this plan ("`main.ts` wires up the features"): since settings versioning, startup and the settings live in the engine, which the tests drive without `main.ts`. Wiring the features in `main.ts` would mean duplicating it in the harness.
  - `src/settings.ts` and `src/migrations/` stay where they are: both stores are versioned as a whole, for every feature. `settings-tab.ts` stays too.
- **Performance:** keep the filter path allocation-free: the hooks keep the features with an `allow` in an array, walked with an index loop.
- **Fakes:** the fake Sync needs no changes. Hooks tests add a second fake "plugin" patching `_sync` and the filter after us, and check it keeps working when we unload.
- **Lint:** the rule exception for timers in `src/engine.ts` (it runs under Node in the tests) extends to `src/sync/` and `src/features/`.

## Steps

1. [x] `around` with tests.
2. [x] `SyncHooks` with tests against the fake Sync.
3. [x] Move the engine onto `SyncHooks`, keeping all requirement tests green.
4. [x] Split tag blocking out of the engine into `src/features/tag-blocking/`, with `manifest.ts` and `tags.ts`.
5. [ ] Verify: tests, randomised runs, real-Sync tests, measurements.
6. [ ] Docs (DESIGN.md layout and hooks), remove plan.
