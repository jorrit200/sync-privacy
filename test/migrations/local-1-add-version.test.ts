import assert from "node:assert/strict";
import { test } from "node:test";
import { LOCAL_KEYS, type LocalStore, migrateLocal, readLocal } from "../../src/settings.ts";

test("local 1: unversioned keys stay where they are and get a version", () => {
  const before: [string, unknown][] = [
    [LOCAL_KEYS.deviceId, "0123456789ab"],
    [LOCAL_KEYS.blockList, ["personal"]],
    [LOCAL_KEYS.protectLocal, false],
    [LOCAL_KEYS.userPaused, true],
    [LOCAL_KEYS.manifests, { "sync-privacy/x.md": { personal: ["YQ"] } }],
  ];
  const m = new Map<string, unknown>(before);
  const store: LocalStore = { loadLocalStorage: (k) => m.get(k) ?? null, saveLocalStorage: (k, v) => void m.set(k, v) };
  assert.equal(migrateLocal(store), true);
  assert.deepEqual(m, new Map([...before, [LOCAL_KEYS.version, 1]]));
  assert.deepEqual(readLocal(store), {
    deviceId: "0123456789ab",
    blockList: ["personal"],
    protectLocal: false,
    userPaused: true,
    manifests: { "sync-privacy/x.md": { personal: ["YQ"] } },
    acceptedVersions: [],
    versionWarned: null,
  });
});
