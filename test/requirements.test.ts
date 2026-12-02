import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { registerCli } from "../src/cli.ts";
import { type Status } from "../src/engine.ts";
import { type Device, World, note } from "./harness.ts";

const P = "personal";

/** A writer device "home" (no block list) and a blocking device "work" blocking #personal. */
async function setup(opts: { work?: boolean } = {}) {
  const world = new World();
  const home = await world.device("home");
  await home.engine!.setTrackedTags([P]);
  let work: Device | undefined;
  if (opts.work !== false) {
    work = await world.device("work");
    await work.engine!.setTrackedTags([P]);
    await work.engine!.setBlockList([P]);
  }
  await world.settle();
  return { world, home, work: work! };
}

/** True when the path is gone or marked deleted on the server. */
function deletedOnServer(world: World, path: string): boolean {
  const f = world.server.files[path];
  return !f || f.deleted;
}

describe("manifest", () => {
  test("FR-1 a manifest note is kept in the vault and synced", async () => {
    const { world, home, work } = await setup();
    await home.write("diary.md", note([P]));
    await world.settle();
    const m = home.engine!.manifestPath;
    assert.ok(home.has(m), "manifest exists on the writer");
    assert.ok(world.server.current(m) !== null, "manifest is on the server");
    assert.ok(work.has(m), "manifest reached the blocking device");
    assert.equal(work.engine!.status().blockedCount, 1);
  });

  test("FR-2 gaining a tracked tag blocks the note", async () => {
    const { world, home, work } = await setup();
    await home.write("a.md", note([], "hello"));
    await world.settle();
    assert.ok(work.has("a.md"));
    await home.write("b.md", note([], "untagged first"));
    await world.settle();
    await home.write("b.md", note([], "now #personal inline"));
    await world.settle();
    assert.equal(work.engine!.status().blockedCount, 1);
    assert.notEqual(work.read("b.md"), home.read("b.md"), "tagged version never reaches work");
  });

  test("FR-2 nested and differently cased tags count", async () => {
    const { world, home, work } = await setup();
    await home.write("n.md", note(["Personal/health"]));
    await home.write("i.md", note([], "about #PERSONAL/family"));
    await world.settle();
    assert.ok(!work.has("n.md"));
    assert.ok(!work.has("i.md"));
    assert.equal(work.engine!.status().blockedCount, 2);
  });

  test("FR-2 renaming a blocked note keeps it blocked", async () => {
    const { world, home, work } = await setup();
    await home.write("old.md", note([P]));
    await world.settle();
    await home.rename("old.md", "dir/new.md");
    await world.settle();
    assert.ok(!work.has("old.md"));
    assert.ok(!work.has("dir/new.md"));
    assert.ok(world.server.current("dir/new.md") !== null);
  });

  test("FR-2 deleting a blocked note removes it from the manifest", async () => {
    const { world, home, work } = await setup();
    await home.write("gone.md", note([P]));
    await world.settle();
    assert.equal(work.engine!.status().blockedCount, 1);
    await home.remove("gone.md");
    await world.settle();
    assert.equal(work.engine!.status().blockedCount, 0);
  });

  test("FR-2 changing the tracked tags rebuilds the manifest", async () => {
    const { world, home, work } = await setup();
    await work.engine!.setBlockList([P, "health"]);
    await home.engine!.setTrackedTags([P, "health"]);
    await work.engine!.setTrackedTags([P, "health"]);
    await world.settle();
    await home.write("h.md", note(["health"]));
    await world.settle();
    assert.ok(!work.has("h.md"));
    await home.engine!.setTrackedTags([P]);
    await work.engine!.setTrackedTags([P]);
    await world.settle();
    assert.ok(work.has("h.md"), "no longer tracked, so no longer blocked");
  });

  test("FR-3 a writer that hasn't seen the tag yet doesn't unblock the note", async () => {
    const { world, home, work } = await setup();
    const phone = await world.device("phone");
    await phone.engine!.setTrackedTags([P]);
    await home.write("a.md", note([], "plain"));
    await world.settle();
    await phone.quit();
    await home.write("a.md", note([P], "private"));
    await world.settle();
    await phone.boot();
    await phone.write("other.md", note([P]));
    await world.settle();
    assert.notEqual(work.read("a.md"), home.read("a.md"));
    assert.notEqual(home.engine!.manifestPath, phone.engine!.manifestPath);
    assert.equal(work.engine!.status().blockedCount, 2);
  });

  test("FR-4 the manifest does not show note paths in plain text", async () => {
    const { world, home } = await setup();
    await home.write("Secret diary/Why I like her.md", note([P]));
    await world.settle();
    const m = home.read(home.engine!.manifestPath)!;
    assert.ok(!m.includes("Why I like her"));
    assert.ok(!m.includes("Secret diary"));
  });

  test("FR-5 a corrupt manifest is rebuilt, not read as empty", async () => {
    const { world, home, work } = await setup();
    await home.write("x.md", note([P]));
    await world.settle();
    await home.write(home.engine!.manifestPath, "garbage");
    await world.settle();
    assert.equal(work.engine!.status().blockedCount, 1);
    assert.ok(!work.has("x.md"));
  });
});

describe("blocking", () => {
  test("FR-6 the block list is per device and not in the synced settings", async () => {
    const { world, home, work } = await setup();
    assert.deepEqual(home.engine!.status().blockList, []);
    assert.deepEqual(work.engine!.status().blockList, [P]);
    const other = await world.device("other", "missing");
    other.settings = structuredClone(work.settings);
    await other.enable();
    assert.deepEqual(other.engine!.status().blockList, [], "synced settings carry no block list");
    await work.restart();
    assert.deepEqual(work.engine!.status().blockList, [P], "survives a restart");
  });

  test("FR-7 new and changed blocked notes are not downloaded", async () => {
    const { world, home, work } = await setup();
    await home.write("p.md", note([P], "v1"));
    await world.settle();
    await home.write("p.md", note([P], "v2"));
    await world.settle();
    assert.ok(!work.has("p.md"));
    assert.ok(work.sync.syncLog.every((l) => l.file !== "p.md"), "never touched by work's sync");
  });

  test("FR-7 a first sync of the vault skips blocked notes", async () => {
    const { world, home } = await setup({ work: false });
    await home.write("p.md", note([P]));
    await home.write("q.md", note([]));
    await world.settle();
    const fresh = await world.device("fresh", "enabled", { syncPaused: true });
    await fresh.engine!.setBlockList([P]);
    fresh.sync.setPause(false);
    await world.settle();
    assert.ok(fresh.has("q.md"));
    assert.ok(!fresh.has("p.md"));
  });

  test("FR-8 a pending manifest is downloaded before other pending files", async () => {
    const { world, home, work } = await setup();
    await home.write("a.md", note([], "plain"));
    await world.settle();
    await work.quit();
    await home.write("a.md", note([P], "now private"));
    await home.write("b.md", note([P], "new private"));
    await world.settle();
    await work.boot();
    await world.settle();
    assert.notEqual(work.read("a.md"), home.read("a.md"));
    assert.ok(!work.has("b.md"));
  });

  test("FR-9 the manifest is uploaded before a newly tagged note", async () => {
    const { world, home } = await setup();
    await home.write("t.md", note([], "plain"));
    await world.settle();
    const from = world.server.log.length;
    await home.write("t.md", note([P], "tagged"));
    await world.settle();
    const pushes = world.server.log.slice(from).map((f) => f.path);
    const m = home.engine!.manifestPath;
    assert.ok(pushes.includes("t.md"));
    assert.ok(pushes.indexOf(m) >= 0 && pushes.indexOf(m) < pushes.indexOf("t.md"), pushes.join(", "));
  });

  test("FR-9 a note created with a tracked tag follows the manifest", async () => {
    const { world, home } = await setup();
    const from = world.server.log.length;
    await home.write("new.md", note([P]));
    await world.settle();
    const pushes = world.server.log.slice(from).map((f) => f.path);
    const m = home.engine!.manifestPath;
    assert.ok(pushes.indexOf(m) >= 0 && pushes.indexOf(m) < pushes.indexOf("new.md"), pushes.join(", "));
  });

  test("FR-10 removing the tag downloads the note", async () => {
    const { world, home, work } = await setup();
    await home.write("u.md", note([P], "x"));
    await world.settle();
    await home.write("u.md", note([], "x"));
    await world.settle();
    assert.equal(work.read("u.md"), home.read("u.md"));
    assert.ok(!deletedOnServer(world, "u.md"));
  });

  test("FR-10 emptying the block list downloads blocked notes", async () => {
    const { world, home, work } = await setup();
    await home.write("u.md", note([P], "x"));
    await world.settle();
    await work.engine!.setBlockList([]);
    await world.settle();
    assert.equal(work.read("u.md"), home.read("u.md"));
    assert.ok(!deletedOnServer(world, "u.md"));
  });

  test("FR-11 existing copies stay, are listed and can be removed locally", async () => {
    const { world, home, work } = await setup();
    await home.write("e.md", note([], "plain"));
    await world.settle();
    assert.ok(work.has("e.md"));
    await home.write("e.md", note([P], "plain"));
    await world.settle();
    assert.ok(work.has("e.md"), "left in place");
    assert.deepEqual(work.engine!.status().existingCopies, ["e.md"]);
    await work.engine!.removeExistingCopies();
    await world.settle();
    assert.ok(!work.has("e.md"));
    assert.ok(home.has("e.md"));
    assert.ok(!deletedOnServer(world, "e.md"));
    assert.deepEqual(work.engine!.status().existingCopies, []);
  });

  test("FR-7 a tagged copy downloaded while disabled is blocked again after re-enabling", async () => {
    const { world, home, work } = await setup();
    await home.write("r.md", note([P], "v1"));
    await world.settle();
    await work.disable();
    await world.settle();
    assert.ok(work.has("r.md"));
    await work.enable();
    await world.settle();
    assert.deepEqual(work.engine!.status().existingCopies, ["r.md"]);
    await home.write("r.md", note([P], "v2"));
    await world.settle();
    assert.equal(work.read("r.md"), note([P], "v1"), "later versions stay off");
  });

  test("FR-11 a removed tagged copy stays removed", async () => {
    const { world, home, work } = await setup();
    await home.write("t.md", note([P], "v1"));
    await world.settle();
    await work.disable();
    await world.settle();
    await work.enable();
    await world.settle();
    assert.deepEqual(work.engine!.status().existingCopies, ["t.md"]);
    await work.engine!.removeExistingCopies();
    await world.settle();
    assert.ok(!work.has("t.md"), "not downloaded again");
    assert.ok(work.engine!.status().blockedCount >= 1);
    assert.ok(home.has("t.md"));
    assert.ok(!deletedOnServer(world, "t.md"));
  });

  test("FR-12 devices without a block list sync tagged notes normally", async () => {
    const { world, home, work } = await setup();
    const phone = await world.device("phone");
    await work.write("w.md", note([P], "from work"));
    await world.settle();
    assert.equal(phone.read("w.md"), work.read("w.md"));
    assert.equal(home.read("w.md"), work.read("w.md"));
    await home.remove("w.md");
    await world.settle();
    assert.ok(!phone.has("w.md"));
  });

  test("FR-18 local edits are protected by default", async () => {
    const { world, home, work } = await setup();
    assert.equal(work.engine!.status().protectLocal, true);
    await work.write("w.md", note([P], "from work"));
    await world.settle();
    assert.equal(home.read("w.md"), note([P], "from work"));
    assert.equal(work.read("w.md"), note([P], "from work"), "stays on work");
  });

  test("FR-18 unprotected: a note written here uploads, then is removed locally only", async () => {
    const { world, home, work } = await setup();
    await work.engine!.setProtectLocal(false);
    await work.write("w.md", note([P], "from work"));
    await world.settle();
    assert.equal(home.read("w.md"), note([P], "from work"), "uploaded first");
    assert.ok(!work.has("w.md"), "removed on work");
    assert.ok(!deletedOnServer(world, "w.md"));
    assert.equal(world.server.current("w.md"), note([P], "from work"));
    await home.write("w.md", note([P], "edited at home"));
    await world.settle();
    assert.ok(!work.has("w.md"), "later versions stay off");
  });

  test("FR-18 unprotected: an edited note written here uploads its edit before removal", async () => {
    const { world, home, work } = await setup();
    await work.write("w.md", note([P], "v1"));
    await world.settle();
    await work.write("w.md", note([P], "v2"));
    await work.engine!.setProtectLocal(false);
    await world.settle();
    assert.equal(home.read("w.md"), note([P], "v2"));
    assert.equal(world.server.current("w.md"), note([P], "v2"));
    assert.ok(!work.has("w.md"));
  });

  test("FR-18 switching protection off removes existing copies right away, locally only", async () => {
    const { world, home, work } = await setup();
    await home.write("e.md", note([], "plain"));
    await world.settle();
    await home.write("e.md", note([P], "private"));
    await world.settle();
    assert.deepEqual(work.engine!.status().existingCopies, ["e.md"]);
    await work.engine!.setProtectLocal(false);
    await world.settle();
    assert.ok(!work.has("e.md"));
    assert.equal(home.read("e.md"), note([P], "private"));
    assert.ok(!deletedOnServer(world, "e.md"));
    assert.deepEqual(work.engine!.status().existingCopies, []);
  });

  test("FR-18 the confirmation counts the notes switching protection off removes right away", async () => {
    const { world, home, work } = await setup();
    for (const p of ["e.md", "f.md"]) await home.write(p, note([], "plain"));
    await world.settle();
    for (const p of ["e.md", "f.md"]) await home.write(p, note([P], "private"));
    await work.write("w.md", note([P], "written at work"));
    await world.settle();
    await work.write("f.md", note([], "plain, edited at work"));
    await world.settle();
    assert.equal(home.read("w.md"), note([P], "written at work"), "home lists the note written at work");
    const removable = await work.engine!.removableIfUnprotected();
    assert.deepEqual(removable, ["e.md", "w.md"]);
    assert.ok(work.has("e.md") && work.has("w.md"), "counting removes nothing");
    assert.equal(work.engine!.status().protectLocal, true);
    await work.engine!.setProtectLocal(false);
    await world.settle();
    assert.ok(!work.has("e.md") && !work.has("w.md"));
    assert.equal(work.read("f.md"), note([], "plain, edited at work"));
  });

  test("FR-18 unprotected: a copy with edits the server never got stays", async () => {
    const { world, home, work } = await setup();
    await home.write("e.md", note([], "plain"));
    await world.settle();
    await home.write("e.md", note([P], "private"));
    await world.settle();
    await work.write("e.md", note([], "plain, edited at work"));
    await world.settle();
    await work.engine!.setProtectLocal(false);
    await world.settle();
    assert.equal(work.read("e.md"), note([], "plain, edited at work"));
    assert.deepEqual(work.engine!.status().existingCopies, ["e.md"]);
    assert.equal(home.read("e.md"), note([P], "private"));
  });

  test("FR-18 unprotected: removing the tag elsewhere downloads the note again", async () => {
    const { world, home, work } = await setup();
    await work.engine!.setProtectLocal(false);
    await work.write("w.md", note([P], "from work"));
    await world.settle();
    assert.ok(!work.has("w.md"));
    await home.write("w.md", note([], "not private anymore"));
    await world.settle();
    assert.equal(work.read("w.md"), note([], "not private anymore"));
    assert.ok(!deletedOnServer(world, "w.md"));
  });

  test("FR-18 the setting is per device and survives a restart", async () => {
    const { world, home, work } = await setup();
    await work.engine!.setProtectLocal(false);
    await work.restart();
    await world.settle();
    assert.equal(work.engine!.status().protectLocal, false);
    assert.equal(home.engine!.status().protectLocal, true);
  });
});

describe("settings", () => {
  const VERSION_KEY = "sync-privacy:version";

  test("FR-19 settings without a version are migrated and keep their meaning", async () => {
    const world = new World();
    const home = await world.device("home", "missing");
    home.settings = { trackedTags: [P] };
    await home.enable();
    const work = await world.device("work", "missing", { syncPaused: true });
    work.settings = { trackedTags: [P] };
    work.local.set("sync-privacy:blockList", [P]);
    work.local.set("sync-privacy:protectLocal", false);
    await work.enable();
    assert.deepEqual(home.settings, { trackedTags: [P] }, "loading writes nothing");
    assert.equal(work.local.get(VERSION_KEY), 1, "local storage is stamped with its version");
    assert.deepEqual(work.engine!.status().blockList, [P]);
    assert.equal(work.engine!.status().protectLocal, false);
    await home.write("a.md", note([P]));
    await world.settle();
    assert.ok(!work.has("a.md"), "tracked and blocked as before");
    await home.engine!.setTrackedTags([P, "health"]);
    assert.deepEqual(home.settings, { version: 1, trackedTags: ["health", P] });
  });

  test("FR-19 saving keeps settings changed elsewhere and settings this version doesn't know", async () => {
    const { home } = await setup({ work: false });
    // Sync brought a newer file meanwhile, from a device with a newer plugin on the same version.
    home.settings = { version: 1, trackedTags: ["other"], future: { a: 1 } };
    await home.engine!.setTrackedTags([P, "health"]);
    assert.deepEqual(home.settings, { version: 1, trackedTags: ["health", P], future: { a: 1 } });
  });

  test("FR-19 synced settings from a newer version are read but never overwritten", async () => {
    const world = new World();
    const home = await world.device("home", "missing");
    const newer = { version: 99, trackedTags: [P], reshaped: { tags: [P] } };
    home.settings = structuredClone(newer);
    await home.enable();
    const work = await world.device("work");
    await work.engine!.setBlockList([P]);
    assert.deepEqual(home.engine!.status().trackedTags, [P], "understood settings are used");
    assert.equal(home.engine!.status().settingsReadOnly, true);
    assert.equal(home.notices.filter((n) => n.includes("newer")).length, 1, home.notices.join("\n"));
    await home.engine!.setTrackedTags(["other"]);
    await home.engine!.reloadSettings();
    assert.deepEqual(home.settings, newer, "never written");
    assert.deepEqual(home.engine!.status().trackedTags, [P]);
    assert.equal(home.notices.filter((n) => n.includes("newer")).length, 1, "told once");
    await home.write("a.md", note([P]));
    await world.settle();
    assert.ok(!work.has("a.md"), "still listed in the manifest");
  });

  test("FR-19 a save that finds newer settings on disk writes nothing", async () => {
    const { home } = await setup({ work: false });
    const newer = { version: 99, trackedTags: ["other"] };
    home.settings = structuredClone(newer);
    await home.engine!.setTrackedTags([P, "health"]);
    assert.deepEqual(home.settings, newer);
    assert.equal(home.engine!.status().settingsReadOnly, true);
    assert.ok(home.notices.some((n) => n.includes("newer")), home.notices.join("\n"));
  });

  test("FR-19 per-device settings from a newer version install no hooks and keep Sync paused", async () => {
    const { world, home, work } = await setup();
    await home.write("s.md", note([P]));
    await world.settle();
    for (const d of [home, work]) {
      await d.quit();
      await d.boot("missing");
      d.local.set(VERSION_KEY, 99);
      d.local.delete("sync-privacy:blockList");
      const before = new Map(d.local);
      await d.enable();
      assert.equal(d.engine!.status().hooked, false, d.name);
      assert.ok(d.sync.pause, `${d.name}: Sync paused`);
      assert.ok(d.notices.some((n) => n.includes("newer")), d.notices.join("\n"));
      assert.deepEqual(new Map(d.local), before, `${d.name}: local storage untouched`);
    }
    await world.settle();
    assert.ok(!work.has("s.md"));
    assert.ok(!deletedOnServer(world, "s.md"));
  });

  test("FR-19 synced settings changed on disk apply without a restart", async () => {
    const { world, home, work } = await setup();
    await home.write("h.md", note(["health"]));
    await world.settle();
    await work.engine!.setBlockList([P, "health"]);
    home.settings = { version: 1, trackedTags: ["health", P] };
    await home.engine!.reloadSettings();
    await world.settle();
    assert.deepEqual(home.engine!.status().trackedTags, ["health", P]);
    assert.equal(work.engine!.status().blockedCount, 1, "home's manifest lists the note");
    home.settings = { version: 99, trackedTags: [P] };
    await home.engine!.reloadSettings();
    assert.equal(home.engine!.status().settingsReadOnly, true);
    assert.ok(home.notices.some((n) => n.includes("newer")), home.notices.join("\n"));
  });
});

describe("safety", () => {
  test("FR-13 a restart without the plugin keeps Sync paused", async () => {
    const { world, home, work } = await setup();
    await home.write("s.md", note([P]));
    await world.settle();
    await work.restart("crashed");
    await world.settle();
    assert.ok(work.sync.pause, "Sync paused without the plugin");
    assert.ok(!deletedOnServer(world, "s.md"));
    assert.ok(!work.has("s.md"));
  });

  test("FR-13 a normal restart resumes Sync with the filter in place", async () => {
    const { world, home, work } = await setup();
    await home.write("s.md", note([P]));
    await world.settle();
    await work.restart();
    await home.write("after.md", note([]));
    await world.settle();
    assert.ok(!work.sync.pause);
    assert.ok(work.has("after.md"));
    assert.ok(!work.has("s.md"));
    assert.ok(!deletedOnServer(world, "s.md"));
  });

  test("FR-14 no sequence of changes deletes a blocked note remotely", async () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    const { world, home, work } = await setup();
    const paths = ["a.md", "b.md", "c/d.md", "e.md"];
    for (const p of paths) await home.write(p, note([P], p));
    await world.settle();
    for (let step = 0; step < 150; step++) {
      const p = paths[rnd(paths.length)];
      switch (rnd(8)) {
        case 0: await home.write(p, note([P], "edit " + step)); break;
        case 1: await home.write(p, note([], "edit " + step)); break;
        case 2: await work.engine?.setBlockList(rnd(2) ? [P] : []); break;
        case 3: await home.engine!.setTrackedTags(rnd(2) ? [P] : []); break;
        case 4: await work.restart(rnd(3) ? "enabled" : "crashed"); break;
        case 5: await work.quit(); await work.boot(); break;
        case 6: if (work.engine) { await work.disable(); await work.enable(); } break;
        case 7: if (work.engine) await work.engine.removeExistingCopies(); break;
      }
      await world.settle();
      for (const q of paths) assert.ok(!deletedOnServer(world, q), `step ${step}: ${q} deleted remotely`);
    }
  });

  test("FR-15 disabling the plugin downloads blocked notes, then Sync runs plainly", async () => {
    const { world, home, work } = await setup();
    await home.write("d.md", note([P]));
    await world.settle();
    await work.disable();
    await world.settle();
    assert.equal(work.read("d.md"), home.read("d.md"));
    assert.ok(!work.sync.pause);
    await work.restart("missing");
    await home.write("later.md", note([]));
    await world.settle();
    assert.ok(!work.sync.pause);
    assert.ok(work.has("later.md"));
    assert.ok(!deletedOnServer(world, "d.md"));
  });

  test("FR-16 unexpected Sync internals install no hooks and keep Sync paused", async () => {
    const { world, home, work } = await setup();
    await home.write("s.md", note([P]));
    await world.settle();
    await work.quit();
    await work.boot("missing");
    (work.sync.filter as { _allowSyncFile?: unknown })._allowSyncFile = undefined;
    await work.enable();
    await world.settle();
    assert.equal(work.engine!.status().hooked, false);
    assert.ok(work.sync.pause);
    assert.ok(work.notices.some((n) => n.includes("_allowSyncFile")), work.notices.join("\n"));
    assert.ok(!deletedOnServer(world, "s.md"));
  });

  test("FR-13 the plugin waits for Sync to load its saved state before resuming it", async () => {
    const { world, home, work } = await setup();
    await home.write("s.md", note([P]));
    await world.settle();
    await work.quit();
    await work.boot("missing");
    work.sync.dataLoaded = false;
    const started = work.enable();
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(work.sync.pause, "still paused while Sync loads");
    work.sync.dataLoaded = true;
    await started;
    await world.settle();
    assert.ok(!work.sync.pause);
    assert.ok(!work.has("s.md"));
  });
});

describe("version guard", () => {
  const UNVERIFIED = "9.9.0";
  const told = (d: Device, version: string) => d.notices.filter((n) => n.includes(version)).length;

  /** Restarts the device on another Obsidian version. */
  async function upgrade(d: Device, version: string) {
    await d.quit();
    d.appVersion = version;
    await d.boot();
  }

  test("FR-20 an unverified version keeps a blocking device paused until accepted", async () => {
    const { world, home, work } = await setup();
    await home.write("s.md", note([P]));
    await world.settle();
    await upgrade(work, UNVERIFIED);
    await home.write("later.md", note([], "plain"));
    await world.settle();
    let s = work.engine!.status();
    assert.equal(s.hooked, true);
    assert.equal(s.obsidianVersion, UNVERIFIED);
    assert.equal(s.versionVerified, false);
    assert.equal(s.versionHold, true);
    assert.ok(s.verifiedVersions.includes("1.15.1"));
    assert.ok(work.sync.pause, "Sync paused");
    assert.ok(!work.has("later.md"), "nothing downloaded while held");
    assert.equal(told(work, UNVERIFIED), 1, work.notices.join("\n"));

    work.sync.setPause(false);
    await world.settle();
    assert.ok(work.sync.pause, "Sync's own resume doesn't bypass the guard");
    assert.ok(!work.has("later.md"));
    assert.equal(told(work, UNVERIFIED), 2, "the user is told where to resume");

    await work.engine!.acceptVersion();
    await world.settle();
    s = work.engine!.status();
    assert.equal(s.versionHold, false);
    assert.equal(s.versionAccepted, true);
    assert.ok(!work.sync.pause, "Sync resumed");
    assert.ok(work.has("later.md"));
    assert.ok(!work.has("s.md"));
    assert.ok(!deletedOnServer(world, "s.md"));
  });

  test("FR-20 an accepted version needs no confirmation again; another unverified one does", async () => {
    const { world, work } = await setup();
    await upgrade(work, UNVERIFIED);
    await work.engine!.acceptVersion();
    await work.restart();
    await world.settle();
    assert.ok(!work.sync.pause);
    assert.equal(work.engine!.status().versionHold, false);
    assert.equal(told(work, UNVERIFIED), 1);
    await upgrade(work, "9.9.1");
    await world.settle();
    assert.ok(work.sync.pause);
    assert.equal(work.engine!.status().versionHold, true);
  });

  test("FR-20 a user's own pause is kept when the version is accepted", async () => {
    const { world, work } = await setup();
    await upgrade(work, UNVERIFIED);
    work.sync.setPause(true);
    await work.engine!.acceptVersion();
    await world.settle();
    assert.ok(work.sync.pause);
  });

  test("FR-20 a device without a block list runs as usual and is told once per version", async () => {
    const { world, home, work } = await setup();
    await upgrade(home, UNVERIFIED);
    await home.write("t.md", note([P]));
    await home.write("u.md", note([]));
    await world.settle();
    assert.ok(!home.sync.pause);
    assert.equal(home.engine!.status().versionHold, false);
    assert.ok(work.has("u.md") && !work.has("t.md"));
    await home.restart();
    await world.settle();
    assert.equal(told(home, UNVERIFIED), 1, home.notices.join("\n"));
    await upgrade(home, "9.9.1");
    assert.equal(told(home, "9.9.1"), 1);
  });

  test("FR-20 setting a block list on an unverified version pauses Sync; emptying it resumes", async () => {
    const { world, home } = await setup();
    await upgrade(home, UNVERIFIED);
    await world.settle();
    await home.engine!.setBlockList(["other"]);
    assert.ok(home.sync.pause);
    assert.equal(home.engine!.status().versionHold, true);
    await home.engine!.setBlockList([]);
    await world.settle();
    assert.ok(!home.sync.pause);
    assert.equal(home.engine!.status().versionHold, false);
  });

  test("FR-20 disabling the plugin while held lets Sync run and download blocked notes", async () => {
    const { world, home, work } = await setup();
    await home.write("d.md", note([P]));
    await world.settle();
    await upgrade(work, UNVERIFIED);
    await work.disable();
    await world.settle();
    assert.ok(!work.sync.pause);
    assert.equal(work.read("d.md"), home.read("d.md"));
    assert.ok(!deletedOnServer(world, "d.md"));
  });
});

describe("status", () => {
  test("FR-17 status reports hooks, counts, existing copies and manifest time", async () => {
    const { world, home, work } = await setup();
    await home.write("e.md", note([]));
    await world.settle();
    await home.write("e.md", note([P]));
    await home.write("f.md", note([P]));
    await world.settle();
    const s = work.engine!.status();
    assert.equal(s.hooked, true);
    assert.equal(s.blockedCount, 2);
    assert.deepEqual(s.existingCopies, ["e.md"]);
    assert.equal(typeof s.manifestUpdated, "number");
    assert.equal(s.obsidianVersion, "1.15.1");
    assert.equal(s.versionVerified, true);
    assert.equal(s.versionHold, false);
  });

  test("FR-17 status changes are reported while subscribed", async () => {
    const { world, home, work } = await setup();
    const seen: Status[] = [];
    const unsubscribe = work.engine!.onChange((s) => seen.push(s));
    await home.write("g.md", note([P]));
    await world.settle();
    await waitFor(() => seen.at(-1)?.blockedCount === 1);
    await work.write("g.md", "a copy made here");
    await waitFor(() => seen.at(-1)?.existingCopies.length === 1);
    await work.engine!.removeExistingCopies();
    await waitFor(() => seen.at(-1)?.existingCopies.length === 0);

    unsubscribe();
    const count = seen.length;
    await home.write("h.md", note([P]));
    await world.settle();
    await sleep(600);
    assert.equal(work.engine!.status().blockedCount, 2);
    assert.equal(seen.length, count, "no calls after unsubscribing");
  });

  test("FR-17 status listeners are called at most every 500 ms, and only on a change", async () => {
    const { world, home, work } = await setup();
    const times: number[] = [];
    work.engine!.onChange(() => times.push(Date.now()));
    await work.write("untagged.md", note([]));
    await world.settle();
    await sleep(600);
    assert.equal(times.length, 0, "an unblocked note changes nothing the status shows");
    for (let i = 0; i < 6; i++) {
      await home.write(`burst ${i}.md`, note([P]));
      await world.settle();
      await sleep(150);
    }
    await sleep(600);
    assert.equal(work.engine!.status().blockedCount, 6);
    assert.ok(times.length >= 2, `called ${times.length} times`);
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 490, `calls ${times[i] - times[i - 1]} ms apart`);
  });
});

describe("command line", () => {
  type Answer = { ok: boolean; command: string; error?: string; removed?: string[] } & Partial<Status> & { pluginVersion?: string };

  /** Registers the CLI commands as Obsidian would for `d`'s plugin, and returns a way to run them. */
  function cli(d: Device) {
    const handlers = new Map<string, (params: Record<string, string>) => string | Promise<string>>();
    const plugin = {
      manifest: { version: "0.0.0-test" },
      get engine() {
        return d.engine!;
      },
      registerCliHandler(command: string, _description: string, _flags: unknown, handler: (params: Record<string, string>) => string | Promise<string>) {
        handlers.set(command, handler);
      },
    };
    assert.equal(registerCli(plugin), true);
    const run = async (command: string): Promise<Answer> => {
      const h = handlers.get(command);
      assert.ok(h, `${command} is registered`);
      return JSON.parse(await h({})) as Answer;
    };
    return { commands: [...handlers.keys()].sort(), run };
  }

  test("FR-21 status is the settings tab's status as JSON, with the plugin version", async () => {
    const { world, home, work } = await setup();
    await home.write("e.md", note([], "plain"));
    await world.settle();
    await home.write("e.md", note([P], "private"));
    await world.settle();
    const { run } = cli(work);
    for (const command of ["sync-privacy", "sync-privacy:status"]) {
      const a = await run(command);
      assert.deepEqual(a, { ok: true, command, pluginVersion: "0.0.0-test", ...work.engine!.status() });
      assert.equal(a.blockedCount, 1);
      assert.deepEqual(a.existingCopies, ["e.md"]);
    }
  });

  test("FR-21 remove-copies removes existing copies locally only and lists them", async () => {
    const { world, home, work } = await setup();
    await home.write("e.md", note([], "plain"));
    await world.settle();
    await home.write("e.md", note([P], "private"));
    await world.settle();
    const { run } = cli(work);
    assert.deepEqual(await run("sync-privacy:remove-copies"), { ok: true, command: "sync-privacy:remove-copies", removed: ["e.md"] });
    await world.settle();
    assert.ok(!work.has("e.md"));
    assert.equal(home.read("e.md"), note([P], "private"));
    assert.ok(!deletedOnServer(world, "e.md"));
    assert.deepEqual((await run("sync-privacy:status")).existingCopies, []);
    assert.deepEqual((await run("sync-privacy:remove-copies")).removed, [], "nothing left to remove");
  });

  test("FR-21 remove-copies fails, removing nothing, while the hooks aren't active", async () => {
    const { world, home, work } = await setup();
    await home.write("e.md", note([], "plain"));
    await world.settle();
    await home.write("e.md", note([P], "private"));
    await world.settle();
    await work.quit();
    await work.boot("missing");
    (work.sync.filter as { _allowSyncFile?: unknown })._allowSyncFile = undefined;
    await work.enable();
    const { run } = cli(work);
    const a = await run("sync-privacy:remove-copies");
    assert.equal(a.ok, false);
    assert.match(a.error ?? "", /_allowSyncFile/);
    assert.ok(work.has("e.md"), "nothing removed");
    const s = await run("sync-privacy:status");
    assert.deepEqual([s.ok, s.hooked], [true, false], "status still answers");
  });

  test("FR-21 nothing that changes settings is available on the command line", async () => {
    const { work } = await setup();
    assert.deepEqual(cli(work).commands, ["sync-privacy", "sync-privacy:remove-copies", "sync-privacy:status"]);
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) assert.fail("condition not reached in time");
    await sleep(20);
  }
}
