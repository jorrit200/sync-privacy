import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePath, encodePath, parse, serialize, type Entries } from "../src/features/tag-blocking/manifest.ts";
import { carries, tagsOf, trackedTagsOf } from "../src/features/tag-blocking/tags.ts";

test("tags: frontmatter, inline, nested and case", () => {
  const tags = tagsOf({ frontmatter: { tags: ["Personal/Health", "#x"] }, tags: [{ tag: "#Work" }] });
  assert.deepEqual(tags, ["personal/health", "work", "x"]);
  assert.ok(carries("personal/health", "personal"));
  assert.ok(!carries("personality", "personal"));
  assert.deepEqual(trackedTagsOf(tags, ["personal", "home"]), ["personal"]);
  assert.deepEqual(tagsOf({ frontmatter: { tags: "a, b c" } }), ["a", "b", "c"]);
});

test("manifest: paths round-trip, including unicode", () => {
  for (const p of ["a.md", "Dir/Why I like her.md", "Feanwâlden/ü 😬.md"]) assert.equal(decodePath(encodePath(p)), p);
});

test("manifest: serialize and parse are inverse and deterministic", () => {
  const e: Entries = new Map([
    ["personal", new Set(["b.md", "a/c.md"])],
    ["health", new Set(["x.md"])],
    ["empty", new Set()],
  ]);
  const text = serialize(e, "dev1");
  assert.equal(text, serialize(new Map([...e].reverse()), "dev1"));
  const back = parse(text)!;
  assert.deepEqual([...back.keys()].sort(), ["health", "personal"]);
  assert.deepEqual([...back.get("personal")!].sort(), ["a/c.md", "b.md"]);
  assert.ok(!text.includes("a/c.md"));
});

test("manifest: unreadable input parses as null", () => {
  for (const t of ["", "garbage", "```sync-privacy\nv9\n```", "```sync-privacy\nv1\nnotag\n```", "```sync-privacy\nv1\n#t\n!!\n```"])
    assert.equal(parse(t), null, JSON.stringify(t));
  assert.deepEqual(parse("```sync-privacy\nv1\n```"), new Map());
});
