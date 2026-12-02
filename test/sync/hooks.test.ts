import assert from "node:assert/strict";
import { test } from "node:test";
import { LOCAL_KEYS } from "../../src/settings.ts";
import { around } from "../../src/sync/around.ts";
import { type SyncFeature, SyncHooks, checkSync } from "../../src/sync/hooks.ts";
import { FakeApp } from "../fake-obsidian.ts";
import { FakeServer, type FakeSync } from "../fake-sync.ts";

/** A writer device `a` and a device `b` whose Sync is hooked. */
async function setup(appVersion = "1.15.1") {
  const server = new FakeServer();
  const a = new FakeApp("a", server, new Map(), new Map());
  const b = new FakeApp("b", server, new Map(), new Map());
  a.sync.connect();
  b.sync.connect();
  const hooks = new SyncHooks(b, appVersion);
  const settle = async () => {
    for (let i = 0; i < 20; i++) {
      await a.sync.requestSync();
      await b.sync.requestSync();
    }
  };
  return { server, a, b, hooks, settle };
}

/** A feature blocking the paths in `blocked`. */
function blocker(blocked = new Set<string>(), failClosed = false) {
  const state = { blocked, failClosed, steps: [] as string[] };
  const feature: SyncFeature = {
    allow: (path) => (state.blocked.has(path) ? false : undefined),
    beforeStep: () => void state.steps.push("before"),
    afterStep: () => (state.steps.push("after"), false),
    needsFailClosed: () => state.failClosed,
    release: () => state.blocked.clear(),
  };
  return Object.assign(state, feature);
}

async function attach(hooks: SyncHooks, userPaused = false) {
  assert.equal(await hooks.attach(), null);
  hooks.install(userPaused);
  await hooks.resume();
}

test("hooks: a feature's false keeps a file from downloading; no opinion leaves it to Sync", async () => {
  const { a, b, hooks, settle } = await setup();
  const f = blocker(new Set(["secret.md"]));
  hooks.add(f);
  await attach(hooks);
  b.sync.setIgnoreFolders(["Ignored"]);
  await a.vault.create("secret.md", "s");
  await a.vault.create("plain.md", "p");
  await a.vault.create("Ignored/x.md", "x");
  await settle();
  assert.ok(!b.vault.files.has("secret.md"));
  assert.ok(b.vault.files.has("plain.md"));
  assert.ok(!b.vault.files.has("Ignored/x.md"), "Sync's own filter still applies");
});

test("hooks: any false wins across features", async () => {
  const { a, b, hooks, settle } = await setup();
  hooks.add(blocker(new Set(["one.md"])));
  hooks.add(blocker(new Set(["two.md"])));
  hooks.add({ allow: () => true });
  await attach(hooks);
  for (const p of ["one.md", "two.md", "three.md"]) await a.vault.create(p, p);
  await settle();
  assert.deepEqual([...b.vault.files.keys()].sort(), ["three.md"]);
});

test("hooks: steps run between beforeStep and afterStep; afterStep can ask for another step", async () => {
  const { a, hooks, settle } = await setup();
  const f = blocker();
  let again = 2;
  const steps: string[] = [];
  hooks.add(f);
  hooks.add({ afterStep: () => (steps.push("after2"), again-- > 0) });
  await attach(hooks);
  await settle();
  f.steps.length = 0;
  steps.length = 0;
  again = 2;
  await a.vault.create("n.md", "n");
  await settle();
  assert.ok(f.steps.length >= 2 && f.steps.length % 2 === 0);
  assert.deepEqual(f.steps.slice(0, 2), ["before", "after"]);
  assert.ok(steps.length >= 3, "two extra steps were asked for and run");
});

test("hooks: refilter queues newly allowed files for download, never deletes them remotely", async () => {
  const { server, a, b, hooks, settle } = await setup();
  const f = blocker(new Set(["n.md"]));
  hooks.add(f);
  await attach(hooks);
  await a.vault.create("n.md", "keep me");
  await settle();
  assert.ok(!b.vault.files.has("n.md"));
  assert.equal(hooks.refilter(() => f.blocked.clear()), true);
  await settle();
  assert.equal(b.vault.files.get("n.md"), "keep me");
  assert.equal(server.current("n.md"), "keep me");
});

test("hooks: refilter does nothing unless hooked", async () => {
  const { hooks } = await setup();
  let ran = false;
  assert.equal(
    hooks.refilter(() => (ran = true)),
    false,
  );
  assert.equal(ran, false);
});

test("hooks: fail-closed keeps Sync's saved state paused; the user's pause is recorded", async () => {
  const { b, hooks } = await setup();
  const f = blocker(new Set(), true);
  hooks.add(f);
  await attach(hooks);
  assert.equal(b.sync.pause, false);
  assert.equal(b.sync.persisted!.pause, true, "saved paused while fail-closed");
  b.sync.setPause(true);
  assert.equal(b.localStorage.get(LOCAL_KEYS.userPaused), true);
  b.sync.setPause(false);
  assert.equal(b.localStorage.get(LOCAL_KEYS.userPaused), false);
  f.failClosed = false;
  await hooks.persistPause();
  assert.equal(b.sync.persisted!.pause, false);
});

test("hooks: resume applies the user's pause choice without recording it again", async () => {
  const { b, hooks } = await setup();
  hooks.add(blocker());
  await attach(hooks, true);
  assert.equal(b.sync.pause, true);
  assert.equal(b.localStorage.has(LOCAL_KEYS.userPaused), false);
});

test("hooks: an unverified version keeps Sync paused while fail-closed, also against the user's resume, until accepted", async () => {
  const { a, b, hooks, settle } = await setup("9.9.0");
  const f = blocker(new Set(), true);
  hooks.add(f);
  let refused = 0;
  hooks.onResumeRefused = () => refused++;
  await attach(hooks);
  assert.equal(hooks.versionVerified, false);
  assert.equal(hooks.versionHold, true);
  assert.ok(b.sync.pause);
  b.sync.setPause(false);
  assert.ok(b.sync.pause, "the user's resume is refused");
  assert.equal(refused, 1);
  assert.equal(b.loadLocalStorage(LOCAL_KEYS.userPaused), false, "the user's choice is kept for later");
  await a.vault.create("x.md", "x");
  await settle();
  assert.ok(!b.vault.files.has("x.md"));
  hooks.acceptVersion();
  assert.equal(hooks.versionHold, false);
  assert.deepEqual(b.loadLocalStorage(LOCAL_KEYS.acceptedVersions), ["9.9.0"]);
  assert.ok(!b.sync.pause);
  await settle();
  assert.ok(b.vault.files.has("x.md"));
});

test("hooks: the version guard follows fail-closed and lets go on release", async () => {
  const { b, hooks } = await setup("9.9.0");
  const f = blocker();
  hooks.add(f);
  await attach(hooks);
  assert.equal(hooks.versionHold, false, "nothing needs fail-closed");
  assert.ok(!b.sync.pause);
  f.failClosed = true;
  hooks.applyVersionGuard();
  assert.ok(b.sync.pause);
  f.failClosed = false;
  hooks.applyVersionGuard();
  assert.ok(!b.sync.pause);
  f.failClosed = true;
  hooks.applyVersionGuard();
  hooks.releaseAll();
  hooks.remove();
  await hooks.runUnhooked();
  assert.ok(!b.sync.pause, "a disable runs Sync with the user's choice");
});

test("hooks: unexpected Sync internals install nothing and pause only when fail-closed is needed", async () => {
  for (const failClosed of [false, true]) {
    const { b, hooks } = await setup();
    hooks.add(blocker(new Set(), failClosed));
    (b.sync as unknown as Record<string, unknown>)._sync = undefined;
    assert.equal(await hooks.attach(), "unexpected");
    assert.deepEqual(hooks.problems, ["_sync"]);
    assert.equal(hooks.sync, null);
    assert.ok(!Object.hasOwn(b.sync.filter, "_allowSyncFile"), "the filter isn't patched");
    assert.equal(b.sync.pause, failClosed);
  }
  assert.deepEqual(checkSync(null), ["sync plugin instance"]);
});

test("hooks: waits for Sync to load its data, and gives up after the timeout", async () => {
  const { b, hooks } = await setup();
  hooks.add(blocker(new Set(), true));
  b.sync.dataLoaded = false;
  setTimeout(() => (b.sync.dataLoaded = true), 120);
  const t0 = Date.now();
  assert.equal(await hooks.attach(), null);
  assert.ok(Date.now() - t0 >= 100);

  const other = await setup();
  other.hooks.add(blocker(new Set(), true));
  other.b.sync.dataLoaded = false;
  assert.equal(await other.hooks.attach(80), "not loaded");
  assert.deepEqual(other.hooks.problems, ["Sync never finished loading its data"]);
  assert.equal(other.hooks.sync, null);
  assert.equal(other.b.sync.pause, true);
});

test("hooks: releaseAll lets Sync download what was blocked and run unhooked", async () => {
  const { a, b, hooks, settle } = await setup();
  const f = blocker(new Set(["n.md"]), true);
  hooks.add(f);
  await attach(hooks);
  await a.vault.create("n.md", "n");
  await settle();
  assert.ok(!b.vault.files.has("n.md"));
  hooks.releaseAll();
  hooks.remove();
  await hooks.runUnhooked();
  await settle();
  assert.equal(b.vault.files.get("n.md"), "n");
  assert.equal(b.sync.persisted!.pause, false);
  assert.ok(!Object.hasOwn(b.sync, "_sync") && !Object.hasOwn(b.sync.filter, "_allowSyncFile"), "patches removed");
});

test("hooks: deactivate keeps Sync paused in memory while fail-closed", async () => {
  const { b, hooks } = await setup();
  hooks.add(blocker(new Set(), true));
  await attach(hooks);
  hooks.deactivate();
  hooks.remove();
  assert.equal(b.sync.pause, true);
});

/** Another plugin patching the same Sync methods, after us. */
function otherPlugin(sync: FakeSync) {
  const seen = { steps: 0, filtered: 0 };
  const remove = around(sync, {
    _sync: (old) =>
      async function (this: FakeSync) {
        seen.steps++;
        return old.call(this);
      },
  });
  const removeFilter = around(sync.filter, {
    _allowSyncFile: (old) =>
      function (this: unknown, path: string, folder: boolean) {
        seen.filtered++;
        return old.call(this, path, folder);
      },
  });
  return {
    seen,
    remove: () => {
      remove();
      removeFilter();
    },
  };
}

test("hooks: another plugin's patches made after ours keep working when we unload", async () => {
  const { a, b, hooks, settle } = await setup();
  const f = blocker(new Set(["n.md"]), true);
  hooks.add(f);
  await attach(hooks);
  const other = otherPlugin(b.sync);
  await a.vault.create("n.md", "n");
  await settle();
  assert.ok(!b.vault.files.has("n.md"));
  assert.ok(other.seen.steps > 0 && other.seen.filtered > 0);

  hooks.releaseAll();
  hooks.remove();
  await hooks.runUnhooked();
  f.steps.length = 0;
  other.seen.steps = 0;
  await a.vault.create("m.md", "m");
  await settle();
  assert.ok(b.vault.files.has("m.md") && b.vault.files.has("n.md"));
  assert.ok(other.seen.steps > 0, "the other plugin's step patch still runs");
  assert.deepEqual(f.steps, [], "ours doesn't");
  assert.ok(Object.hasOwn(b.sync, "_sync"), "the other plugin's patch is still installed");

  // Our pass-throughs, outermost again, take themselves out on their next call.
  other.remove();
  await b.sync.requestSync();
  b.sync.filter._allowSyncFile("x.md", false);
  assert.ok(!Object.hasOwn(b.sync, "_sync") && !Object.hasOwn(b.sync.filter, "_allowSyncFile"), "all patches gone");
});

test("hooks: another plugin unloading first leaves ours working", async () => {
  const { a, b, hooks, settle } = await setup();
  hooks.add(blocker(new Set(["n.md"])));
  await attach(hooks);
  const other = otherPlugin(b.sync);
  other.remove();
  await a.vault.create("n.md", "n");
  await a.vault.create("m.md", "m");
  await settle();
  assert.ok(!b.vault.files.has("n.md") && b.vault.files.has("m.md"));
  assert.equal(other.seen.steps, 0);
});
