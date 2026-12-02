// Measurements for NFR-1 to NFR-4, against the fake Obsidian app with Sync
// paused (the fake Sync isn't built for large vaults; these measure the
// engine's own work).
// Usage: npm run measure [-- --json]

import { World, note, tick } from "../test/harness.ts";
import { SyncPrivacy } from "../src/engine.ts";
import { encodePath, serialize, type Entries } from "../src/features/tag-blocking/manifest.ts";

const json = process.argv.includes("--json");
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const results: Record<string, string> = {};
const pathOf = (i: number) => `notes/${i % 50}/note ${i}.md`;

/** A device with `n` notes, the first `tracked` tagged #personal, Sync paused by the user. */
async function device(n: number, tracked: number, extra: Map<string, string> = new Map()) {
  const world = new World();
  const d = await world.device("dev", "missing", { syncPaused: true });
  d.local.set("sync-privacy:userPaused", true);
  for (let i = 0; i < n; i++) d.files.set(pathOf(i), note(i < tracked ? ["personal"] : ["other"], `body ${i}`));
  for (const [p, c] of extra) d.files.set(p, c);
  await d.quit();
  await d.boot("missing", { syncPaused: true });
  await tick();
  return d;
}

function start(d: Awaited<ReturnType<typeof device>>, debounceMs?: number) {
  const engine = new SyncPrivacy({
    app: d.app,
    loadSettings: async () => ({ trackedTags: ["personal"] }),
    saveSettings: async () => {},
    notify: () => {},
    appVersion: "1.15.1",
    hashFile: async () => null,
    debounceMs,
  });
  return engine.start().then(() => engine);
}

// NFR-1: tag change to own manifest written, with the default debounce.
{
  const d = await device(1000, 100);
  const engine = await start(d);
  await new Promise((r) => setTimeout(r, 500));
  const times: number[] = [];
  for (let i = 0; i < 10; i++) {
    const path = `fresh ${i}.md`;
    const t0 = performance.now();
    await d.write(path, note(["personal"]));
    while (!(d.read(engine.manifestPath) ?? "").includes(encodePath(path))) await new Promise((r) => setTimeout(r, 2));
    times.push(performance.now() - t0);
  }
  results["NFR-1 manifest update latency (median of 10)"] = `${median(times).toFixed(0)} ms`;
  engine.unload();
}

// NFR-2: filter time per path, 10 000 paths checked, 1 000 of them blocked.
{
  const entries: Entries = new Map([["personal", new Set(Array.from({ length: 1000 }, (_, i) => pathOf(i)))]]);
  const d = await device(0, 0, new Map([["sync-privacy/other.md", serialize(entries, "other")]]));
  d.local.set("sync-privacy:blockList", ["personal"]);
  const engine = await start(d, 0);
  const filter = d.sync.filter;
  const paths = Array.from({ length: 10_000 }, (_, i) => pathOf(i));
  const runs: number[] = [];
  for (let r = 0; r < 9; r++) {
    const t0 = performance.now();
    for (const p of paths) filter._allowSyncFile(p, false);
    runs.push(((performance.now() - t0) * 1000) / paths.length);
  }
  results["NFR-2 filter time per path (median of 9 runs)"] = `${median(runs).toFixed(2)} µs (blocked: ${engine.status().blockedCount})`;
  engine.unload();
}

// NFR-3: full rebuild of the own manifest, 10 000 notes of which 1 000 tracked.
{
  const d = await device(10_000, 1000);
  const engine = await start(d, 0);
  const e = (engine as unknown as { tagBlocking: { rebuildOwn(): void; expectedOwnText(): string } }).tagBlocking;
  const runs: number[] = [];
  for (let r = 0; r < 5; r++) {
    const t0 = performance.now();
    e.rebuildOwn();
    e.expectedOwnText();
    runs.push(performance.now() - t0);
  }
  results["NFR-3 full rebuild, 10 000 notes (median of 5)"] = `${median(runs).toFixed(0)} ms`;
  // NFR-4 from the same vault's real manifest.
  const size = new TextEncoder().encode(e.expectedOwnText()).length;
  results["NFR-4 manifest size, 1 000 tracked notes"] = `${(size / 1024).toFixed(1)} KB`;
  engine.unload();
}

if (json) console.log(JSON.stringify(results, null, 2));
else for (const [k, v] of Object.entries(results)) console.log(`${k}: ${v}`);
process.exit(0);
