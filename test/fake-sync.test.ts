// Checks that the fake Sync reproduces the real behaviours sync-privacy relies
// on or must defend against.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeApp } from "./fake-obsidian.ts";
import { FakeServer } from "./fake-sync.ts";

async function pair() {
  const server = new FakeServer();
  const a = new FakeApp("a", server, new Map(), new Map());
  const b = new FakeApp("b", server, new Map(), new Map());
  a.sync.connect();
  b.sync.connect();
  const settle = async () => {
    for (let i = 0; i < 20; i++) {
      await a.sync.requestSync();
      await b.sync.requestSync();
    }
  };
  return { server, a, b, settle };
}

test("files sync both ways", async () => {
  const { a, b, settle } = await pair();
  await a.vault.create("x.md", "hi");
  await settle();
  assert.equal(b.vault.files.get("x.md"), "hi");
  await b.vault.modify(b.vault.getAbstractFileByPath("x.md")!, "yo");
  await settle();
  assert.equal(a.vault.files.get("x.md"), "yo");
});

test("excluded folders are not downloaded", async () => {
  const { server, a, b, settle } = await pair();
  b.sync.setIgnoreFolders(["Private"]);
  await a.vault.create("Private/p.md", "secret");
  await settle();
  assert.ok(!b.vault.files.has("Private/p.md"));
  assert.equal(server.current("Private/p.md"), "secret");
});

test("re-allowing through changeFilter downloads skipped files", async () => {
  const { server, a, b, settle } = await pair();
  b.sync.setIgnoreFolders(["Private"]);
  await a.vault.create("Private/p.md", "secret");
  await settle();
  b.sync.setIgnoreFolders([]);
  await settle();
  assert.equal(b.vault.files.get("Private/p.md"), "secret");
  assert.equal(server.current("Private/p.md"), "secret");
});

test("re-allowing without changeFilter deletes skipped files remotely", async () => {
  const { server, a, b, settle } = await pair();
  b.sync.setIgnoreFolders(["Private"]);
  await a.vault.create("Private/p.md", "secret");
  await settle();
  b.sync.filter.ignoreFolders = [];
  b.sync.filter.clearCache();
  await settle();
  assert.equal(server.current("Private/p.md"), null);
  assert.ok(!a.vault.files.has("Private/p.md"), "the deletion reached the other device");
});

test("pause is persisted for the next app start", async () => {
  const { server, a } = await pair();
  a.sync.setPause(true);
  const again = new FakeApp("a", server, a.vault.files, new Map(), a.sync.persisted!);
  assert.equal(again.sync.pause, true);
});

test("synchash records the content last exchanged with the server", async () => {
  const { a, b, settle } = await pair();
  await a.vault.create("s.md", "one");
  await settle();
  const h = a.sync.serverFiles["s.md"]!.hash;
  assert.equal(a.sync.localFiles["s.md"]!.synchash, h, "set on upload");
  assert.equal(b.sync.localFiles["s.md"]!.synchash, h, "set on download");
  await b.vault.modify(b.vault.getAbstractFileByPath("s.md")!, "two");
  b.sync.scanFiles();
  assert.equal(b.sync.localFiles["s.md"]!.synchash, h, "a local edit keeps it");
  assert.notEqual(b.sync.localFiles["s.md"]!.hash, h);
});
