import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSynced } from "../../src/settings.ts";

test("synced 1: unversioned settings get a version and keep their tracked tags and unknown keys", () => {
  const { data, settings, newer } = loadSynced({ trackedTags: ["personal"], other: { a: 1 } });
  assert.equal(newer, false);
  assert.deepEqual(data, { version: 1, trackedTags: ["personal"], other: { a: 1 } });
  assert.deepEqual(settings, { trackedTags: ["personal"] });
});
