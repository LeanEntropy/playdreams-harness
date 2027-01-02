// godot-editor.mjs open: spawns `GODOT_BIN -e --path <gameDir>` detached + hidden and leases it;
// refuses a port held by another project with the fix; never spawns over an unreadable owner; and
// PARITY — against the real shipped bridge adapter, the editor launcher and mcp-env-launch.mjs set
// the same port key to the same derived port. Nothing real is launched: spawns are injected.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openEditor } from "./godot-editor.mjs";
import { COLLISION_FIX, derivedBridgePort } from "./lib/bridge-port-derive.mjs";
import { activePortSpec } from "./lib/editor-bridge-port.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { launch } from "./mcp-env-launch.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SHIPPED = join(HERE, "..", "engines", "godot", "editor-bridges");
const ADAPTER = JSON.parse(readFileSync(join(SHIPPED, "gopeak.json"), "utf8"));

function project(config) {
  const root = makeTempDir("godot-editor-");
  const dir = join(root, ".playdreams", "engines", "godot", "editor-bridges");
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(SHIPPED, "gopeak.json"), join(dir, "gopeak.json"));
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify(config));
  return root;
}
const spy = (pid = 4321) => {
  const calls = [];
  const fn = (command, args, opts) => {
    calls.push({ command, args, opts });
    return Object.assign(new EventEmitter(), { pid, kill() {}, unref() {} });
  };
  return { calls, fn };
};
const noLease = async () => ({ written: true });
const free = () => ({ listening: false });
const base = { env: {}, fileEnv: { GODOT_BIN: "C:/Godot/godot.exe" }, leaseFn: noLease };

test("open spawns GODOT_BIN -e --path <gameDir>, detached and hidden, and leases it", async () => {
  const root = project({ engine: "godot", gameDir: "game" });
  const s = spy();
  const leases = [];
  const leaseFn = async (child, o) => {
    leases.push({ pid: child.pid, kind: o.kind });
    return { written: true };
  };
  const r = await openEditor({
    ...base,
    root,
    platform: "win32",
    spawnFn: s.fn,
    probe: free,
    leaseFn,
  });
  assert.equal(r.ok, true);
  const c = s.calls[0];
  assert.equal(c.command, "C:/Godot/godot.exe");
  assert.deepEqual(c.args, ["-e", "--path", resolve(root, "game")]);
  assert.deepEqual([c.opts.detached, c.opts.windowsHide, c.opts.stdio], [true, true, "ignore"]);
  assert.deepEqual(leases, [{ pid: 4321, kind: "godot-editor" }]);
  assert.deepEqual(r.env, {}, "no opt-in: no port key added");
  assert.equal(c.opts.env.GODOT_BRIDGE_PORT, undefined);
  assert.equal(r.port, 6505, "unset config keeps the default");
});

test("another Godot than the game's: the result carries a warning; the same version none", async () => {
  const root = project({ engine: "godot", gameDir: "." });
  writeFileSync(
    join(root, "project.godot"),
    'config/features=PackedStringArray("4.7", "Mobile")\n',
  );
  const open = (majorMinor) =>
    openEditor({
      ...base,
      root,
      spawnFn: spy().fn,
      probe: free,
      versionFn: () => ({ majorMinor }),
    });
  assert.match((await open("4.8")).warning, /game is on Godot 4\.7.*is Godot 4\.8/);
  assert.equal((await open("4.7")).warning, undefined);
});

test("a forced collision (injected derive) refuses with the fix and spawns nothing", async () => {
  const root = project({ engine: "godot", editorBridgePort: "derived" });
  const s = spy();
  const probe = () => ({
    listening: true,
    ownerAlive: true,
    owningPid: 99,
    ownerCmd: '"C:\\Godot\\godot.exe" -e --path "D:\\other\\project"',
  });
  const r = await openEditor({
    ...base,
    root,
    platform: "win32",
    spawnFn: s.fn,
    probe,
    derive: () => 17500,
  });
  assert.equal(r.ok, false);
  assert.equal(r.verdict, "collision");
  assert.ok(r.error.includes(COLLISION_FIX), r.error);
  assert.equal(s.calls.length, 0);
});

test("an unreadable listener owner is unverifiable: refused, never reported ready", async () => {
  const root = project({ engine: "godot", editorBridgePort: 17777 });
  const s = spy();
  const probe = () => ({ listening: true, ownerAlive: true, owningPid: 5, ownerCmd: null });
  const r = await openEditor({ ...base, root, platform: "win32", spawnFn: s.fn, probe });
  assert.deepEqual([r.ok, r.verdict, r.ready], [false, "unverifiable", false]);
  assert.equal(s.calls.length, 0);
});

test("this project's editor already on the port: proceeds without a second editor", async () => {
  const root = project({ engine: "godot", editorBridgePort: 17777 });
  const s = spy();
  const probe = () => ({
    listening: true,
    ownerAlive: true,
    owningPid: 8,
    ownerCmd: `godot.exe -e --path "${root}\\"`,
  });
  const r = await openEditor({ ...base, root, platform: "win32", spawnFn: s.fn, probe });
  assert.deepEqual([r.ok, r.alreadyOpen, r.ready], [true, true, true]);
  assert.equal(s.calls.length, 0);
});

function fakeInstall(root) {
  const tree = join(root, ".playdreams", "mcp-external", "trees", "t1");
  for (const [name, version, bin] of [
    ["gopeak", "2.4.1", { gopeak: "dist/cli.js" }],
    ["ws", "8.18.3", {}],
  ]) {
    const d = join(tree, "node_modules", name);
    mkdirSync(join(d, "dist"), { recursive: true });
    writeFileSync(join(d, "dist", "cli.js"), "");
    writeFileSync(join(d, "package.json"), JSON.stringify({ name, version, bin }));
  }
  writeFileSync(
    join(root, ".playdreams", "mcp-external", "active.json"),
    JSON.stringify({ tree: "trees/t1" }),
  );
}

test("PARITY: both launchers set the same key to the same port (real shipped adapter)", async () => {
  const root = project({ engine: "godot", editorBridgePort: "derived" });
  fakeInstall(root);
  const key = activePortSpec(root).env[0];
  assert.equal(key, ADAPTER.port.env[0]);
  const want = String(derivedBridgePort(root));

  const server = spy();
  const argv = Object.values(ADAPTER.mcpServers)[0].args.slice(1); // after the launcher script
  launch({ argv, root, osEnv: { PATH: "" }, spawnFn: server.fn, stderr: { write() {} } });
  const editor = spy();
  const r = await openEditor({ ...base, root, platform: "win32", spawnFn: editor.fn, probe: free });

  assert.equal(server.calls[0].opts.env[key], want, "the bridge server's port");
  assert.equal(editor.calls[0].opts.env[key], want, "the editor's port");
  assert.ok(server.calls[0].opts.keepEnv.includes(key));
  assert.deepEqual(r.env, { [key]: want });

  // An OS key set: neither launcher adds one.
  const s2 = spy();
  launch({
    argv,
    root,
    osEnv: { PATH: "", [key]: "6600" },
    spawnFn: s2.fn,
    stderr: { write() {} },
  });
  assert.equal(s2.calls[0].opts.env[key], "6600");
  const e2 = spy();
  const r2 = await openEditor({
    ...base,
    env: { [key]: "6600" },
    root,
    platform: "win32",
    spawnFn: e2.fn,
    probe: free,
  });
  assert.deepEqual([r2.env, r2.port, r2.source], [{}, 6600, `env:${key}`]);
});
