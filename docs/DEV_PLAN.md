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

- **`src/sync/around.ts`:** a small stacking-safe `around(obj, {method(old) { return wrapper }})` that returns an uninstaller, modelled on `monkey-around` (MIT; credit it in a comment). Implementing it keeps NFR-7 at "no runtime dependencies". Unit tests: stacking order, removing in any order, and removing after another patch was added on top.
- **`src/sync/hooks.ts`, a `SyncHooks` class.** It owns everything Sync-specific:
  - the shape check (`checkSync`);
  - waiting for `dataLoaded`;
  - the four patches (`filter._allowSyncFile`, `_sync`, `saveData`, `setPause`);
  - the saved-paused state while any feature needs fail-closed;
  - `changeFilter` for all filter changes.
- **What a feature registers with it:**
  - `allow(path, folder)`: `false` blocks, `undefined` has no opinion. Any `false` wins.
  - `beforeStep()` and `afterStep()`. The step is requeued if any of them asks.
  - `needsFailClosed()`: whether Sync must stay paused without the plugin.
  - Changes to the blocked set go through `hooks.refilter(fn)`, which wraps `changeFilter`.
- **Layout:**
  - `src/features/tag-blocking/`: the current engine's tag logic and manifests;
  - `src/sync/`: hooks, `around` and the Sync types;
  - `main.ts` wires up the features.
- **Performance:** keep the filter path allocation-free. With one feature, the layer adds at most one function call per path.
- **Fakes:** the fake Sync needs no changes. Add a test that a second fake "plugin" patching `_sync` after us keeps working when we unload.

## Steps

1. [ ] `around` with tests.
2. [ ] `SyncHooks` with tests against the fake Sync.
3. [ ] Move tag blocking onto `SyncHooks`, keeping all requirement tests green.
4. [ ] Move files into `src/features/tag-blocking/` and `src/sync/`.
5. [ ] Verify: tests, randomised runs, real-Sync tests, measurements.
6. [ ] Docs (DESIGN.md layout and hooks), remove plan.
