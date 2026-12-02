// Randomised safety runs against the fake Obsidian and fake Sync: three devices
// (home and phone write, work blocks #personal), random operations, invariants
// checked after every step.
//
//   general   tagging, block list and tracked tag changes, restarts, crashes,
//             restarts on unverified Obsidian versions and accepting them,
//             disable/enable, copy removal, renames, edits on work.
//             Invariant: no note is ever deleted on the server.
//   leak      only operations that must never leak.
//             Invariant: no tagged version ever reaches work.
//   unprotect work with local edits unprotected, writing and editing itself.
//             Invariants: no remote deletion, nothing written on work is lost
//             unless the user removed it with the button, and at the end work
//             keeps no blocked note whose content is on the server.
//
// Usage: npm run fuzz [-- --seeds 40]

import { type Device, World, note } from "../test/harness.ts";

const P = "personal";
const arg = process.argv.indexOf("--seeds");
const SEEDS = arg > 0 ? Number(process.argv[arg + 1]) : 40;

type Rnd = (n: number) => number;
interface Run {
  world: World;
  home: Device;
  phone: Device;
  work: Device;
  paths: string[];
}

function rng(seed: number): Rnd {
  let s = seed;
  return (n) => ((s = (s * 1103515245 + 12345) % 2 ** 31), s % n);
}

async function setup(paths: string[], tagged: string[], unprotected = false): Promise<Run> {
  const world = new World();
  const home = await world.device("home");
  await home.engine!.setTrackedTags([P]);
  const phone = await world.device("phone");
  await phone.engine!.setTrackedTags([P]);
  const work = await world.device("work");
  await work.engine!.setTrackedTags([P]);
  await work.engine!.setBlockList([P]);
  if (unprotected) await work.engine!.setProtectLocal(false);
  await world.settle();
  for (const p of tagged) await home.write(p, note([P], p));
  await world.settle();
  return { world, home, phone, work, paths };
}

function noRemoteDeletion(r: Run, paths: string[], where: string): void {
  for (const q of paths) if (!r.world.server.current(q)) throw new Error(`${where}: ${q} deleted on the server`);
}

const guard = { heldSteps: 0 };

async function general(seed: number): Promise<void> {
  const rnd = rng(seed);
  const paths = ["a.md", "b.md", "c/d.md", "e.md", "f.md"];
  const r = await setup(paths, paths);
  const { world, home, phone, work } = r;
  for (let step = 0; step < 120; step++) {
    const p = paths[rnd(paths.length)];
    const w = [home, phone][rnd(2)];
    switch (rnd(11)) {
      case 0: if (w.app) await w.write(p, note([P], "e" + step)); break;
      case 1: if (w.app) await w.write(p, note([], "e" + step)); break;
      case 2: await work.engine?.setBlockList(rnd(2) ? [P] : []); break;
      case 3: await w.engine?.setTrackedTags(rnd(3) ? [P] : []); break;
      case 4:
        // A new Obsidian version now and then, verified or not.
        switch (rnd(5)) {
          case 0: work.appVersion = "1.15.1"; break;
          case 1: case 2: work.appVersion = `9.9.${step}`; break;
        }
        await work.restart(rnd(3) ? "enabled" : "crashed");
        break;
      case 5: await phone.quit(); await phone.boot(); break;
      case 6: if (work.engine) { await work.disable(); await work.enable(); } break;
      case 7: if (work.engine) await work.engine.removeExistingCopies(); break;
      case 8:
        if (w.has(p) && w.app) {
          const tmp = p.replace(".md", "x.md");
          await w.rename(p, tmp);
          await w.rename(tmp, p);
        }
        break;
      case 9: if (work.engine && work.has(p)) await work.write(p, note([P], "work " + step)); break;
      case 10:
        // While the guard holds: Sync's own resume (refused), or accepting the version.
        if (work.engine?.status().versionHold) {
          if (rnd(3)) work.sync.setPause(false);
          else await work.engine.acceptVersion();
        }
        break;
    }
    await world.settle();
    if (work.engine?.status().versionHold) guard.heldSteps++;
    noRemoteDeletion(r, paths, `general seed ${seed} step ${step}`);
  }
}

async function leak(seed: number): Promise<void> {
  const rnd = rng(seed);
  const paths = ["a.md", "b.md", "c/d.md", "e.md", "f.md"];
  const r = await setup(paths, paths);
  const { world, home, phone, work } = r;
  const ops = [0, 1, 4, 5, 7, 8];
  for (let step = 0; step < 120; step++) {
    const p = paths[rnd(paths.length)];
    const w = [home, phone][rnd(2)];
    switch (ops[rnd(ops.length)]) {
      case 0: if (w.app) await w.write(p, note([P], "e" + step)); break;
      case 1: if (w.app) await w.write(p, note([], "e" + step)); break;
      case 4: await work.restart(rnd(3) ? "enabled" : "crashed"); break;
      case 5: await phone.quit(); await phone.boot(); break;
      case 7: if (work.engine) await work.engine.removeExistingCopies(); break;
      case 8:
        if (w.has(p) && w.app) {
          const tmp = p.replace(".md", "x.md");
          await w.rename(p, tmp);
          await w.rename(tmp, p);
        }
        break;
    }
    await world.settle();
    for (const q of paths) {
      const c = work.read(q);
      if (c && c.includes(P)) throw new Error(`leak seed ${seed} step ${step}: ${q} reached work: ${JSON.stringify(c)}`);
    }
    noRemoteDeletion(r, paths, `leak seed ${seed} step ${step}`);
  }
}

const totals = { removed: 0, keptEdited: 0 };

async function unprotect(seed: number): Promise<void> {
  const rnd = rng(seed);
  const paths = ["a.md", "b.md", "c/d.md", "e.md", "f.md", "g.md"];
  const r = await setup(paths, paths.slice(0, 4), true);
  const { world, home, phone, work } = r;
  // Latest content written on work per path, until another device or the button replaces it.
  const workWrites = new Map<string, string>();
  const notLost = (where: string) => {
    const onServer = new Set(world.server.contents.values());
    const onWork = new Set(work.files.values());
    for (const c of workWrites.values())
      if (!onServer.has(c) && !onWork.has(c)) throw new Error(`${where}: lost ${JSON.stringify(c)}`);
  };
  for (let step = 0; step < 150; step++) {
    const p = paths[rnd(paths.length)];
    const w = [home, phone][rnd(2)];
    switch (rnd(13)) {
      case 0: if (w.app) { workWrites.delete(p); await w.write(p, note([P], "e" + step)); } break;
      case 1: if (w.app) { workWrites.delete(p); await w.write(p, note([], "e" + step)); } break;
      case 2: await work.engine?.setBlockList(rnd(4) ? [P] : []); break;
      case 3: await w.engine?.setTrackedTags(rnd(4) ? [P] : []); break;
      case 4: await work.restart(rnd(4) ? "enabled" : "crashed"); break;
      case 5: await phone.quit(); await phone.boot(); break;
      case 6: if (work.engine) { await work.disable(); await work.enable(); } break;
      case 7:
        if (work.engine) {
          for (const q of work.engine.status().existingCopies) workWrites.delete(q);
          await work.engine.removeExistingCopies();
        }
        break;
      case 8:
        if (w.has(p) && w.app) {
          workWrites.delete(p);
          const tmp = p.replace(".md", "x.md");
          await w.rename(p, tmp);
          await w.rename(tmp, p);
        }
        break;
      case 9:
      case 10:
        if (work.engine) {
          const c = note(rnd(3) ? [P] : [], "work " + step);
          workWrites.set(p, c);
          await work.write(p, c);
        }
        break;
      case 11: await work.engine?.setProtectLocal(rnd(4) === 0); break;
      case 12:
        if (work.engine && work.has(p)) {
          const c = note([P], "work edit " + step);
          workWrites.set(p, c);
          await work.write(p, c);
          await work.engine.setProtectLocal(false);
        }
        break;
    }
    await world.settle();
    noRemoteDeletion(r, paths.slice(0, 4), `unprotect seed ${seed} step ${step}`);
    notLost(`unprotect seed ${seed} step ${step}`);
  }
  // Final state: everything tracked, home tags every note, work writes a new tagged one.
  if (!work.engine) await work.restart("enabled");
  if (!phone.engine) {
    await phone.quit();
    await phone.boot();
  }
  await world.settle();
  for (const d of [home, phone, work]) await d.engine?.setTrackedTags([P]);
  for (const q of paths) await home.write(q, note([P], "final " + q));
  const z = note([P], "final from work");
  await work.write("z.md", z);
  workWrites.set("z.md", z);
  await work.engine!.setBlockList([P]);
  await work.engine!.setProtectLocal(false);
  await world.settle();
  const where = `unprotect seed ${seed} end`;
  if (work.has("z.md")) throw new Error(`${where}: z.md kept on work`);
  if (world.server.current("z.md") !== z) throw new Error(`${where}: z.md not on the server`);
  notLost(where);
  const onServer = new Set(world.server.contents.values());
  for (const p of work.engine!.status().existingCopies)
    if (onServer.has(work.read(p)!)) throw new Error(`${where}: ${p} kept though its content is on the server`);
  totals.removed += paths.filter((p) => !work.has(p)).length;
  totals.keptEdited += work.engine!.status().existingCopies.length;
}

let failures = 0;
for (const [name, run, seeds] of [
  ["general", general, SEEDS],
  ["leak", leak, SEEDS],
  ["unprotect", unprotect, Math.round(SEEDS * 1.5)],
] as const) {
  let failed = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    try {
      await run(seed);
    } catch (e) {
      failed++;
      console.log(String(e));
    }
  }
  failures += failed;
  console.log(`${name}: ${seeds} seeds, ${failed} failed`);
}
console.log(`general: the version guard held Sync paused for ${guard.heldSteps} steps`);
console.log(`unprotect end state: ${totals.removed} notes removed from work, ${totals.keptEdited} kept with unsynced edits`);
console.log(`failures ${failures}`);
process.exit(failures ? 1 : 0);
