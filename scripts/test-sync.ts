// End-to-end test against real Obsidian Sync.
//
// Needs two open vaults on this machine, connected to the same (throwaway!)
// remote vault, with community plugins enabled:
//   SP_HOME_VAULT  a writer device (default sp-test-home)
//   SP_WORK_VAULT  a blocking device (default sp-test-work)
// The current build is installed into both and the plugin reloaded.
//
// Usage: npm run build && npm run test:sync

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, readFile } from "node:fs/promises";
import { before, test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const HOME = process.env.SP_HOME_VAULT ?? "sp-test-home";
const WORK = process.env.SP_WORK_VAULT ?? "sp-test-work";
const TIMEOUT = 90_000;
const id = Date.now().toString(36);
const P = "personal";

/** Runs JS in a vault. `body` is the inside of an async function; its return value is JSON-encoded. */
async function evalIn<T = unknown>(vault: string, body: string): Promise<T> {
  const code = `(async()=>{const sp=app.plugins.plugins["sync-privacy"];const e=sp?.engine;const s=app.internalPlugins.getPluginById("sync").instance;${body}})().then(r=>JSON.stringify(r===undefined?null:r))`;
  const { stdout } = await run("obsidian", [`vault=${vault}`, "eval", `code=${code}`], { maxBuffer: 1 << 24 });
  const line = stdout.split("\n").find((l) => l.startsWith("=> ") || l.startsWith("Error:"));
  if (!line) throw new Error(`no result from ${vault}: ${stdout}`);
  if (line.startsWith("Error:")) throw new Error(`${vault}: ${line}`);
  return JSON.parse(line.slice(3)) as T;
}

/** Runs one of sync-privacy's command line commands in a vault and returns its JSON answer. */
async function cli<T>(vault: string, command: string): Promise<T & { ok: boolean; error?: string }> {
  const { stdout } = await run("obsidian", [`vault=${vault}`, command], { maxBuffer: 1 << 24 });
  const out = stdout.trim();
  if (!out.startsWith("{")) throw new Error(`${vault} ${command}: ${out}`);
  return JSON.parse(out) as T & { ok: boolean; error?: string };
}

/** Polls `fn` until `ok`. Errors count as not yet: a command is briefly not found while the plugin reloads. */
async function until<T>(what: string, fn: () => Promise<T>, ok: (v: T) => boolean, timeout = TIMEOUT): Promise<T> {
  const start = Date.now();
  let last: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (ok(v)) return v;
      last = v;
    } catch (e) {
      last = e instanceof Error ? e.message : e;
    }
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}; last: ${JSON.stringify(last)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const vaultPath = (v: string) => evalIn<string>(v, "return app.vault.adapter.getBasePath()");
const write = (v: string, path: string, text: string) =>
  evalIn(v, `const p=${JSON.stringify(path)};const dir=p.split("/").slice(0,-1).join("/");if(dir&&!(await app.vault.adapter.exists(dir)))await app.vault.createFolder(dir);const f=app.vault.getAbstractFileByPath(p);if(f)await app.vault.modify(f,${JSON.stringify(text)});else await app.vault.create(${JSON.stringify(path)},${JSON.stringify(text)});s.requestSync();`);
const read = (v: string, path: string) =>
  evalIn<string | null>(v, `try{return await app.vault.adapter.read(${JSON.stringify(path)})}catch{return null}`);
const serverHas = (v: string, path: string) =>
  evalIn<boolean>(v, `const f=s.serverFiles[${JSON.stringify(path)}];return !!f&&!f.deleted`);
type Status = {
  pluginVersion: string;
  hooked: boolean;
  blockedCount: number;
  existingCopies: string[];
  blockList: string[];
  trackedTags: string[];
  protectLocal: boolean;
  settingsReadOnly: boolean;
  obsidianVersion: string;
  versionAccepted: boolean;
  versionHold: boolean;
};
const status = async (v: string) => {
  const s = await cli<Status>(v, "sync-privacy:status");
  if (!s.ok) throw new Error(`${v} status: ${s.error}`);
  return s;
};
/** Removes the existing copies through the command line, and returns the removed paths. */
const removeCopies = async (v: string) => {
  const r = await cli<{ removed: string[] }>(v, "sync-privacy:remove-copies");
  assert.ok(r.ok, r.error);
  return r.removed;
};
const idle = (v: string) =>
  until(
    `${v} synced`,
    () => evalIn<string>(v, "if(!s.syncing)s.requestSync();await new Promise(r=>setTimeout(r,1500));return s.getStatus()+':'+s.newServerFiles.length"),
    (x) => x === "synced:0",
  );
const note = (tags: string[], body: string) => (tags.length ? `---\ntags:\n${tags.map((t) => `  - ${t}`).join("\n")}\n---\n` : "") + body + "\n";
const path = (name: string) => `sp-e2e/${id}/${name}.md`;

before(async () => {
  for (const v of [HOME, WORK]) {
    const dir = `${await vaultPath(v)}/.obsidian/plugins/sync-privacy`;
    await copyFile("dist/main.js", `${dir}/main.js`);
    await copyFile("dist/manifest.json", `${dir}/manifest.json`);
    await run("obsidian", [`vault=${v}`, "plugin:reload", "id=sync-privacy"]);
  }
  await until("plugins hooked", async () => [await status(HOME), await status(WORK)], (s) => s.every((x) => x.hooked));
  await evalIn(HOME, `await e.setTrackedTags([${JSON.stringify(P)}]);await e.setBlockList([])`);
  await evalIn(WORK, `await e.setTrackedTags([${JSON.stringify(P)}]);await e.setBlockList([${JSON.stringify(P)}]);await e.setProtectLocal(true)`);
  await idle(HOME);
  await idle(WORK);
});

test("the command line offers the status and removing copies, nothing that changes settings", async () => {
  const { stdout } = await run("obsidian", [`vault=${WORK}`, "help", "sync-privacy"]);
  const commands = [...stdout.matchAll(/^\s*(sync-privacy\S*?)(?=\s|\[)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(commands, ["sync-privacy", "sync-privacy:remove-copies", "sync-privacy:status"], stdout);
  const manifest = JSON.parse(await readFile("dist/manifest.json", "utf8")) as { version: string };
  for (const command of ["sync-privacy", "sync-privacy:status"]) {
    const s = await cli<Status & { command: string }>(WORK, command);
    assert.deepEqual([s.ok, s.command, s.pluginVersion, s.hooked], [true, command, manifest.version, true]);
  }
  assert.deepEqual(await removeCopies(HOME), [], "a device that blocks nothing has no copies to remove");
});

test("a new tagged note reaches the server but not the blocking device", async () => {
  const p = path("tagged-new");
  await write(HOME, p, note([P], "private"));
  await idle(HOME);
  await until("work sees it remotely", () => serverHas(WORK, p), Boolean);
  await idle(WORK);
  assert.equal(await read(WORK, p), null);
  assert.ok((await status(WORK)).blockedCount >= 1);
});

test("an untagged note syncs; tagging it later leaves the old copy and blocks the new version", async () => {
  const p = path("tagged-later");
  await write(HOME, p, note([], "plain"));
  await until("work gets the plain note", () => read(WORK, p), (c) => c === note([], "plain"));
  await write(HOME, p, note([P], "private now"));
  await idle(HOME);
  await until("work sees the existing copy", () => status(WORK), (s) => s.existingCopies.includes(p));
  await idle(WORK);
  assert.equal(await read(WORK, p), note([], "plain"));
});

test("removing the tag downloads the note", async () => {
  const p = path("untagged");
  await write(HOME, p, note([P], "secret"));
  await idle(HOME);
  await idle(WORK);
  await write(HOME, p, note([], "not secret anymore"));
  await until("work downloads it", () => read(WORK, p), (c) => c === note([], "not secret anymore"));
});

test("removing existing copies deletes them only locally", async () => {
  const p = path("copy");
  await write(HOME, p, note([], "plain"));
  await until("work gets it", () => read(WORK, p), (c) => c !== null);
  await write(HOME, p, note([P], "private"));
  await idle(HOME);
  await until("blocked on work", () => status(WORK), (s) => s.existingCopies.includes(p));
  assert.ok((await removeCopies(WORK)).includes(p));
  await idle(WORK);
  await idle(HOME);
  assert.equal(await read(WORK, p), null);
  assert.equal(await read(HOME, p), note([P], "private"));
  assert.ok(await serverHas(HOME, p));
});

test("while blocking, Sync's saved state says paused; in memory it runs", async () => {
  const r = await evalIn<{ mem: boolean; saved: boolean }>(
    WORK,
    `s.dirty=true;await s.saveData();const d=await s.db.get("data","data");return {mem:s.pause,saved:d.pause}`,
  );
  assert.deepEqual(r, { mem: false, saved: true });
});

test("a plugin reload keeps blocking and never deletes remotely", async () => {
  const p = path("reload");
  await write(HOME, p, note([P], "private"));
  await idle(HOME);
  await idle(WORK);
  await run("obsidian", [`vault=${WORK}`, "plugin:reload", "id=sync-privacy"]);
  await until("hooked again", () => status(WORK), (s) => s.hooked);
  await idle(WORK);
  assert.equal(await read(WORK, p), null);
  assert.ok(await serverHas(HOME, p));
  assert.equal(await read(HOME, p), note([P], "private"));
});

test("disabling the plugin downloads blocked notes; re-enabling blocks again", async () => {
  const p = path("disable");
  await write(HOME, p, note([P], "private"));
  await idle(HOME);
  await idle(WORK);
  assert.equal(await read(WORK, p), null);
  await run("obsidian", [`vault=${WORK}`, "plugin:disable", "id=sync-privacy"]);
  await until("work downloads it", () => read(WORK, p), (c) => c === note([P], "private"));
  const d = await evalIn<{ mem: boolean; saved: boolean }>(WORK, `s.dirty=true;await s.saveData();const d=await s.db.get("data","data");return {mem:s.pause,saved:d.pause}`);
  assert.deepEqual(d, { mem: false, saved: false });
  await run("obsidian", [`vault=${WORK}`, "plugin:enable", "id=sync-privacy"]);
  await until("hooked again", () => status(WORK), (s) => s.hooked && s.blockList.includes(P));
  await until("listed as existing copy", () => status(WORK), (s) => s.existingCopies.includes(p));
  assert.ok((await removeCopies(WORK)).includes(p));
  await idle(WORK);
  await idle(WORK);
  assert.equal(await read(WORK, p), null, "stays removed");
  assert.ok(await serverHas(HOME, p));
});

test("a tagged note written on the blocking device uploads and keeps syncing from there", async () => {
  const p = path("from-work");
  await write(WORK, p, note([P], "written at work"));
  await until("home gets it", () => read(HOME, p), (c) => c === note([P], "written at work"));
  await write(WORK, p, note([P], "edited at work"));
  await until("home gets the edit", () => read(HOME, p), (c) => c === note([P], "edited at work"));
  assert.ok(!(await status(WORK)).existingCopies.includes(p));
});

test("unprotected: notes written here upload, then are removed locally only, and so are old copies", async () => {
  const mine = path("unprotected-mine");
  const old = path("unprotected-old");
  await write(HOME, old, note([], "plain"));
  await until("work gets the plain note", () => read(WORK, old), (c) => c !== null);
  await write(HOME, old, note([P], "private"));
  await idle(HOME);
  await until("old copy listed", () => status(WORK), (s) => s.existingCopies.includes(old));
  try {
    await evalIn(WORK, "await e.setProtectLocal(false)");
    await until("old copy removed", () => read(WORK, old), (c) => c === null);
    await write(WORK, mine, note([P], "written at work"));
    await until("home gets it", () => read(HOME, mine), (c) => c === note([P], "written at work"));
    await until("removed on work", () => read(WORK, mine), (c) => c === null);
    await idle(WORK);
    await idle(HOME);
    assert.equal(await read(HOME, mine), note([P], "written at work"));
    assert.equal(await read(HOME, old), note([P], "private"));
    assert.ok(await serverHas(HOME, mine));
    assert.ok(await serverHas(HOME, old));
    assert.equal(await read(WORK, mine), null);
  } finally {
    await evalIn(WORK, "await e.setProtectLocal(true)");
  }
});

test("settings: saves keep unknown keys, changes on disk apply, and newer settings are never written", async () => {
  const dataPath = `app.vault.configDir+"/plugins/sync-privacy/data.json"`;
  const readData = () => evalIn<Record<string, unknown>>(HOME, `return JSON.parse(await app.vault.adapter.read(${dataPath}))`);
  /** Writes data.json behind the plugin's back, as Sync would, and tells the plugin. */
  const external = (data: unknown) =>
    evalIn(HOME, `await app.vault.adapter.write(${dataPath},${JSON.stringify(JSON.stringify(data))});await sp.onExternalSettingsChange()`);
  const tracked = () => status(HOME).then((s) => s.trackedTags);
  try {
    assert.deepEqual(await readData(), { version: 1, trackedTags: [P] });
    for (const v of [HOME, WORK]) assert.equal(await evalIn(v, `return app.loadLocalStorage("sync-privacy:version")`), 1, v);

    await external({ version: 1, trackedTags: ["e2e-extra", P], future: { id } });
    assert.deepEqual(await tracked(), ["e2e-extra", P], "a change on disk applies");
    await evalIn(HOME, `await e.setTrackedTags([${JSON.stringify(P)}])`);
    assert.deepEqual(await readData(), { version: 1, trackedTags: [P], future: { id } }, "a save keeps unknown keys");

    const newer = { version: 99, trackedTags: [P, "e2e-newer"] };
    await external(newer);
    assert.equal((await status(HOME)).settingsReadOnly, true);
    assert.deepEqual(await tracked(), ["e2e-newer", P], "understood settings are used");
    await evalIn(HOME, "await e.setTrackedTags([])");
    assert.deepEqual(await readData(), newer, "never written");
    const tab = await evalIn<{ disabled: boolean; warning: string }>(
      HOME,
      `app.setting.open();app.setting.openTabById("sync-privacy");await new Promise(r=>setTimeout(r,500));` +
        `const el=app.setting.activeTab.containerEl;const r={disabled:el.querySelector("input[type=text]").disabled,warning:el.querySelector(".mod-warning")?.textContent??""};` +
        `app.setting.close();return r`,
    );
    assert.equal(tab.disabled, true, "the settings tab locks the tracked tags");
    assert.match(tab.warning, /newer version/);
  } finally {
    await external({ version: 1, trackedTags: [P] });
  }
  assert.equal((await status(HOME)).settingsReadOnly, false);
  assert.deepEqual(await tracked(), [P]);
});

/** Opens this plugin's settings tab in `v`, runs `body` (inside an async function, with `el` the tab's content and helpers to find rows, modals and buttons), and closes the settings. */
const inSettings = <T>(v: string, body: string) =>
  evalIn<T>(
    v,
    `app.setting.open();app.setting.openTabById("sync-privacy");await new Promise(r=>setTimeout(r,500));` +
      `const el=app.setting.activeTab.containerEl;const wait=(ms)=>new Promise(r=>setTimeout(r,ms));` +
      `const item=(name)=>[...el.querySelectorAll(".setting-item")].find(i=>i.querySelector(".setting-item-name")?.textContent===name);` +
      // The settings may open in a window of their own; their modals open there.
      `const modal=(title)=>[el.ownerDocument,document].flatMap(d=>[...d.querySelectorAll(".modal-container")]).find(m=>m.querySelector(".modal-title")?.textContent===title);` +
      `const press=(root,text)=>[...root.querySelectorAll("button")].find(b=>b.textContent===text&&b.isShown()).click();` +
      `try{${body}}finally{app.setting.close()}`,
  );

test("version guard: an unverified version keeps the blocking device paused until resumed in the settings", async () => {
  const version = `99.0.0-e2e-${id}`;
  const plain = path("guard-plain");
  const tagged = path("guard-tagged");
  await write(HOME, tagged, note([P], "private"));
  await idle(HOME);
  await idle(WORK);
  try {
    // The same plugin, with a host that reports an unverified version.
    const held = await evalIn<boolean>(
      WORK,
      `e.unload();const n=new e.constructor({...e.host,appVersion:${JSON.stringify(version)}});sp.engine=n;await n.start();return n.status().versionHold`,
    );
    assert.equal(held, true);
    const heldStatus = await status(WORK);
    assert.deepEqual([heldStatus.obsidianVersion, heldStatus.versionHold], [version, true], "the command line reads the running engine");
    assert.equal(await evalIn(WORK, "return s.pause"), true, "Sync paused");

    await run("obsidian", [`vault=${WORK}`, "sync", "on"]);
    assert.equal(await evalIn(WORK, "return s.pause"), true, "Sync's own resume doesn't bypass the guard");

    await write(HOME, plain, note([], "plain"));
    await idle(HOME);
    await new Promise((r) => setTimeout(r, 10_000));
    assert.equal(await read(WORK, plain), null, "nothing downloaded while held");

    const shown = await inSettings<{ desc: string; buttons: number }>(
      WORK,
      `const row=item("Obsidian version");const r={desc:row.querySelector(".setting-item-description").textContent,buttons:[...row.querySelectorAll("button")].filter(b=>b.isShown()).length};` +
        `press(row,"Resume Sync on this version");await wait(500);return r`,
    );
    assert.match(shown.desc, new RegExp(`${version.replace(/[.]/g, "\\.")}: not verified`));
    assert.equal(shown.buttons, 1);
    await until("work downloads the plain note", () => read(WORK, plain), (c) => c === note([], "plain"));
    const st = await status(WORK);
    assert.deepEqual([st.versionHold, st.versionAccepted], [false, true]);
    assert.equal(await evalIn(WORK, "return s.pause"), false, "Sync runs");
    await idle(WORK);
    assert.equal(await read(WORK, tagged), null, "blocked notes stay blocked");
    assert.ok(await serverHas(HOME, tagged));
  } finally {
    await evalIn(
      WORK,
      `const k="sync-privacy:acceptedVersions";app.saveLocalStorage(k,(app.loadLocalStorage(k)??[]).filter(v=>v!==${JSON.stringify(version)}));` +
        `document.querySelectorAll(".notice").forEach(n=>n.textContent.includes(${JSON.stringify(version)})&&n.remove())`,
    );
    await run("obsidian", [`vault=${WORK}`, "plugin:reload", "id=sync-privacy"]);
    await until("hooked again on the verified version", () => status(WORK), (x) => x.hooked && !x.versionHold && x.obsidianVersion !== version);
    await until("Sync runs again", () => evalIn<boolean>(WORK, "return s.pause"), (pause) => !pause);
  }
});

test("switching protection off asks first: cancel keeps it on, confirming removes the counted notes", async () => {
  const p = path("confirm");
  await write(HOME, p, note([], "plain"));
  await until("work gets the plain note", () => read(WORK, p), (c) => c !== null);
  await write(HOME, p, note([P], "private"));
  await idle(HOME);
  await until("listed as existing copy", () => status(WORK), (s) => s.existingCopies.includes(p));
  const removable = await evalIn<string[]>(WORK, "return await e.removableIfUnprotected()");
  assert.ok(removable.includes(p), JSON.stringify(removable));
  const toggle = `const t=()=>item("Protect locally edited files").querySelector(".checkbox-container");`;
  const modal = `const m=modal("Stop protecting local edits?");const r={title:m?.querySelector(".modal-title")?.textContent,text:m?.querySelector(".modal-content")?.textContent};`;
  try {
    const cancelled = await inSettings<{ title: string; text: string; on: boolean }>(
      WORK,
      `${toggle}t().click();await wait(1000);${modal}press(m,"Cancel");await wait(500);` +
        `return {...r,on:t().classList.contains("is-enabled")}`,
    );
    assert.equal(cancelled.title, "Stop protecting local edits?");
    const n = removable.length;
    assert.ok(cancelled.text.includes(n === 1 ? "1 blocked note is removed" : `${n} blocked notes are removed`), cancelled.text);
    assert.deepEqual([cancelled.on, (await status(WORK)).protectLocal], [true, true], "cancel keeps protection on");
    assert.notEqual(await read(WORK, p), null);

    const confirmed = await inSettings<{ on: boolean }>(
      WORK,
      `${toggle}t().click();await wait(1000);${modal}press(m,"Remove them");await wait(500);` +
        `return {on:t().classList.contains("is-enabled")}`,
    );
    assert.deepEqual([confirmed.on, (await status(WORK)).protectLocal], [false, false]);
    await until("removed on work", () => read(WORK, p), (c) => c === null);
    await idle(WORK);
    await idle(HOME);
    assert.equal(await read(HOME, p), note([P], "private"));
    assert.ok(await serverHas(HOME, p));
  } finally {
    await evalIn(WORK, "await e.setProtectLocal(true)");
  }
});
