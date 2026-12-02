import assert from "node:assert/strict";
import { test } from "node:test";
import { LOCAL_MIGRATIONS, SYNCED_MIGRATIONS } from "../src/migrations/index.ts";
import { versionOf } from "../src/migrations/migration.ts";
import {
  LOCAL_DEFAULTS,
  LOCAL_KEYS,
  LOCAL_VERSION,
  type LocalStore,
  SYNCED_VERSION,
  SyncedSettingsStore,
  loadSynced,
  migrateLocal,
  readLocal,
} from "../src/settings.ts";

function memoryStore(entries: [string, unknown][] = []): LocalStore & { m: Map<string, unknown> } {
  const m = new Map(entries);
  return { m, loadLocalStorage: (k) => m.get(k) ?? null, saveLocalStorage: (k, v) => void m.set(k, v) };
}

test("settings: migrations are numbered 1, 2, … in order", () => {
  for (const list of [SYNCED_MIGRATIONS, LOCAL_MIGRATIONS]) list.forEach((m, i) => assert.equal(m.to, i + 1, m.description));
  assert.equal(SYNCED_VERSION, SYNCED_MIGRATIONS.length);
  assert.equal(LOCAL_VERSION, LOCAL_MIGRATIONS.length);
});

test("settings: versions", () => {
  assert.equal(versionOf(undefined), 0);
  assert.equal(versionOf(null), 0);
  assert.equal(versionOf(3), 3);
  for (const v of [-1, 1.5, "1", {}, NaN]) assert.equal(versionOf(v), null, JSON.stringify(v));
});

test("settings: missing or malformed data.json loads as defaults", () => {
  for (const raw of [null, undefined, [], "x", 3]) {
    const l = loadSynced(raw);
    assert.deepEqual(l.settings, { trackedTags: [] });
    assert.equal(l.newer, false);
    assert.deepEqual(l.data, { version: SYNCED_VERSION, trackedTags: [] });
  }
  assert.deepEqual(loadSynced({ version: SYNCED_VERSION, trackedTags: ["#B", 3, "a"] }).settings, { trackedTags: ["a", "b"] });
});

test("settings: data.json from a newer version is read as far as understood and left as is", () => {
  for (const version of [SYNCED_VERSION + 1, "2.0"]) {
    const raw = { version, trackedTags: ["p"], x: 1 };
    const l = loadSynced(raw);
    assert.equal(l.newer, true);
    assert.deepEqual(l.settings, { trackedTags: ["p"] });
    assert.deepEqual(l.data, raw);
  }
});

test("settings: a save writes only the changed keys over the file on disk", async () => {
  let disk: unknown = { trackedTags: ["a"], y: 2 };
  const writes: unknown[] = [];
  const store = new SyncedSettingsStore({
    load: async () => structuredClone(disk),
    save: async (d) => void writes.push((disk = structuredClone(d))),
  });
  await store.load();
  assert.deepEqual(store.settings, { trackedTags: ["a"] });
  assert.equal(writes.length, 0, "loading writes nothing");
  disk = { version: SYNCED_VERSION, trackedTags: ["c"], y: 3, z: 4 };
  assert.equal(await store.save({ trackedTags: ["b"] }), true);
  assert.deepEqual(disk, { version: SYNCED_VERSION, trackedTags: ["b"], y: 3, z: 4 });
  disk = { version: SYNCED_VERSION + 1, trackedTags: ["n"] };
  assert.equal(await store.save({ trackedTags: ["b"] }), false);
  assert.deepEqual(disk, { version: SYNCED_VERSION + 1, trackedTags: ["n"] });
  assert.equal(store.readOnly, true);
  assert.deepEqual(store.settings, { trackedTags: ["n"] });
  assert.equal(writes.length, 1);
});

test("settings: saves are queued and each sees the previous one's write", async () => {
  let disk: unknown = { version: SYNCED_VERSION, trackedTags: [], n: 0 };
  const store = new SyncedSettingsStore({
    load: async () => {
      await new Promise((r) => setTimeout(r, 5));
      return structuredClone(disk);
    },
    save: async (d) => {
      await new Promise((r) => setTimeout(r, 5));
      disk = structuredClone(d);
    },
  });
  await Promise.all([store.save({ trackedTags: ["a"] }), store.save({ trackedTags: ["b"] })]);
  assert.deepEqual(disk, { version: SYNCED_VERSION, trackedTags: ["b"], n: 0 });
});

test("settings: per-device settings from a newer version are left untouched", () => {
  for (const v of [LOCAL_VERSION + 1, "x"]) {
    const s = memoryStore([[LOCAL_KEYS.version, v]]);
    assert.equal(migrateLocal(s), false);
    assert.deepEqual(s.m, new Map([[LOCAL_KEYS.version, v]]));
  }
  const current = memoryStore([[LOCAL_KEYS.version, LOCAL_VERSION]]);
  assert.equal(migrateLocal(current), true);
  assert.deepEqual(current.m, new Map([[LOCAL_KEYS.version, LOCAL_VERSION]]), "nothing to migrate, nothing written");
});

test("settings: malformed per-device settings read as defaults", () => {
  const s = memoryStore([
    [LOCAL_KEYS.deviceId, "not hex"],
    [LOCAL_KEYS.blockList, "personal"],
    [LOCAL_KEYS.protectLocal, "no"],
    [LOCAL_KEYS.userPaused, 1],
    [LOCAL_KEYS.manifests, []],
    [LOCAL_KEYS.acceptedVersions, "1.16.0"],
    [LOCAL_KEYS.versionWarned, 1],
  ]);
  assert.deepEqual(readLocal(s), LOCAL_DEFAULTS);
});

test("settings: accepted Obsidian versions are read without a migration", () => {
  const s = memoryStore([
    [LOCAL_KEYS.version, LOCAL_VERSION],
    [LOCAL_KEYS.acceptedVersions, ["1.16.0", 2]],
    [LOCAL_KEYS.versionWarned, "1.16.1"],
  ]);
  assert.equal(migrateLocal(s), true);
  const local = readLocal(s);
  assert.deepEqual(local.acceptedVersions, ["1.16.0"]);
  assert.equal(local.versionWarned, "1.16.1");
});
