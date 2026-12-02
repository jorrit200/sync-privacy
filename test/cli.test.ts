import assert from "node:assert/strict";
import { test } from "node:test";
import { type CliPlugin, registerCli } from "../src/cli.ts";
import type { Status } from "../src/engine.ts";

type Handler = (params: Record<string, string>) => string | Promise<string>;
type Engine = CliPlugin["engine"];

const status = (over: Partial<Status> = {}) => ({ hooked: true, problems: [], localSettingsNewer: false, ...over }) as Status;

function plugin(engine: Engine) {
  const handlers = new Map<string, Handler>();
  const descriptions = new Map<string, string>();
  const p = {
    engine,
    manifest: { version: "1.2.3" },
    registerCliHandler(command: string, description: string, _flags: unknown, handler: Handler) {
      // Obsidian calls it as a method of the plugin.
      assert.equal(this, p);
      handlers.set(command, handler);
      descriptions.set(command, description);
    },
  };
  const run = async (command: string) => JSON.parse(await handlers.get(command)!({})) as Record<string, unknown>;
  return { p, handlers, descriptions, run };
}

test("cli: nothing is registered without registerCliHandler", () => {
  const engine = { status: () => status(), removeExistingCopies: async () => [] };
  assert.equal(registerCli({ engine, manifest: { version: "1" } }), false);
});

test("cli: every command has a description and answers with JSON", async () => {
  const { p, descriptions, run } = plugin({ status: () => status(), removeExistingCopies: async () => ["a.md"] });
  assert.equal(registerCli(p), true);
  for (const [command, d] of descriptions) {
    assert.ok(d.length > 10, command);
    const a = await run(command);
    assert.equal(a.ok, true, command);
    assert.equal(a.command, command);
  }
});

test("cli: a thrown error is returned as ok: false", async () => {
  const { p, run } = plugin({
    status: () => {
      throw new Error("boom");
    },
    removeExistingCopies: () => Promise.reject(new Error("unused")),
  });
  registerCli(p);
  assert.deepEqual(await run("sync-privacy:status"), { ok: false, command: "sync-privacy:status", error: "boom" });

  p.engine = { status: () => status(), removeExistingCopies: () => Promise.reject(new Error("disk full")) };
  assert.deepEqual(await run("sync-privacy:remove-copies"), { ok: false, command: "sync-privacy:remove-copies", error: "disk full" });
});

test("cli: the engine is read on every call, so a replaced engine answers", async () => {
  const { p, run } = plugin({ status: () => status({ blockedCount: 1 }), removeExistingCopies: async () => [] });
  registerCli(p);
  assert.equal((await run("sync-privacy:status")).blockedCount, 1);
  p.engine = { status: () => status({ blockedCount: 2 }), removeExistingCopies: async () => ["b.md"] };
  assert.equal((await run("sync-privacy:status")).blockedCount, 2);
  assert.deepEqual((await run("sync-privacy:remove-copies")).removed, ["b.md"]);
});

test("cli: remove-copies says why when the hooks aren't active", async () => {
  let removed = 0;
  const remove = async () => {
    removed++;
    return [];
  };
  const cases: [Partial<Status>, RegExp][] = [
    [{ hooked: false, localSettingsNewer: true }, /newer version/],
    [{ hooked: false, problems: ["filter._allowSyncFile"] }, /doesn't look as expected \(filter\._allowSyncFile\)/],
    [{ hooked: false }, /aren't active yet/],
  ];
  for (const [over, why] of cases) {
    const { p, run } = plugin({ status: () => status(over), removeExistingCopies: remove });
    registerCli(p);
    const a = await run("sync-privacy:remove-copies");
    assert.equal(a.ok, false);
    assert.match(String(a.error), why);
  }
  assert.equal(removed, 0, "nothing removed");
});
