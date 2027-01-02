import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  blenderArgs,
  DEFAULT_TIMEOUT_MS,
  parseResult,
  runBlender,
  runBlenderAsync,
} from "./blender-run.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const BIN = "C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe";

test("the launch contract: -b, [blend], factory startup, exit code, script, then args", () => {
  assert.deepEqual(blenderArgs("s.py", ["--x", "1"]), [
    "-b",
    "--factory-startup",
    "--python-exit-code",
    "1",
    "-P",
    "s.py",
    "--",
    "--x",
    "1",
  ]);
  assert.deepEqual(blenderArgs("s.py", [], { blend: "a b.blend" }).slice(0, 3), [
    "-b",
    "a b.blend",
    "--factory-startup",
  ]);
});

test("the last PD_RESULT line wins; none is null", () => {
  const out = 'noise\nPD_RESULT {"ok":true,"n":1}\nmore\nPD_RESULT {"ok":true,"n":2}\n';
  assert.equal(parseResult(out).n, 2);
  assert.equal(parseResult("Blender quit"), null);
});

test("the binary path reaches spawn whole, as an argument array", () => {
  let seen = null;
  const spawn = (bin, args) => {
    seen = { bin, args };
    return { status: 0, stdout: 'PD_RESULT {"ok":true}' };
  };
  const r = runBlender({
    bin: BIN,
    script: "s.py",
    args: ["--model", "C:\\my models\\a.glb"],
    spawn,
  });
  assert.equal(r.ok, true);
  assert.equal(seen.bin, BIN);
  assert.ok(Array.isArray(seen.args));
  assert.equal(seen.args.at(-1), "C:\\my models\\a.glb");
});

test("non-zero exit, a missing result line, and a script-reported failure all fail", () => {
  const spawn1 = () => ({ status: 1, stdout: "", stderr: "Traceback\nValueError: boom" });
  assert.match(runBlender({ bin: "b", script: "s", spawn: spawn1 }).reason, /exited 1.*boom/);
  const spawn2 = () => ({ status: 0, stdout: "done" });
  assert.match(runBlender({ bin: "b", script: "s", spawn: spawn2 }).reason, /no PD_RESULT/);
  const spawn3 = () => ({ status: 0, stdout: 'PD_RESULT {"ok":false,"error":"no meshes"}' });
  assert.equal(runBlender({ bin: "b", script: "s", spawn: spawn3 }).reason, "no meshes");
});

test("a run is bounded: 5 minutes by default, timeoutMs overrides", () => {
  const seen = [];
  const spawn = (_b, _a, o) => {
    seen.push(o.timeout);
    return { status: 0, stdout: 'PD_RESULT {"ok":true}' };
  };
  runBlender({ bin: "b", script: "s", spawn });
  runBlender({ bin: "b", script: "s", spawn, timeoutMs: 1000 });
  runBlender({ bin: "b", script: "s", spawn, timeoutMs: -5 });
  assert.deepEqual(seen, [DEFAULT_TIMEOUT_MS, 1000, DEFAULT_TIMEOUT_MS]);
  assert.equal(DEFAULT_TIMEOUT_MS, 300000);
});

test("a timeout names itself and says only the child this run started was stopped", () => {
  const spawn = () => ({
    status: null,
    error: Object.assign(new Error("spawnSync b ETIMEDOUT"), { code: "ETIMEDOUT" }),
  });
  const r = runBlender({ bin: "b", script: "s", spawn, timeoutMs: 2000 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /timed out after 2s/);
  assert.match(r.reason, /only the Blender process this run started/);
});

test("a script that writes over the input .blend fails, so a user's file is never silently changed", () => {
  const dir = makeTempDir("pd-brun-");
  const blend = join(dir, "user.blend");
  writeFileSync(blend, "original");
  const spawn = () => {
    writeFileSync(blend, "overwritten");
    return { status: 0, stdout: 'PD_RESULT {"ok":true}' };
  };
  const r = runBlender({ bin: "b", script: "s", blend, spawn });
  assert.equal(r.ok, false);
  assert.match(r.reason, /changed the input \.blend/);
  const calm = () => ({ status: 0, stdout: 'PD_RESULT {"ok":true}' });
  assert.equal(runBlender({ bin: "b", script: "s", blend, spawn: calm }).ok, true);
});

test("no shipped Blender script kills Blender by image name (the user's own blender.exe)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const files = [
    ...readdirSync(here)
      .filter((f) => /^blender.*\.mjs$/.test(f) && !f.endsWith(".test.mjs"))
      .map((f) => join(here, f)),
    ...readdirSync(join(here, "blender"))
      .filter((f) => f.endsWith(".py"))
      .map((f) => join(here, "blender", f)),
  ];
  assert.ok(files.length >= 4);
  for (const f of files)
    assert.doesNotMatch(readFileSync(f, "utf8"), /taskkill[^\n]*\/IM|pkill|killall/i, f);
});

// A fake ChildProcess: streams the given output, then closes with `code`. A `hang` child never
// exits until killed; kill() closes it with the signal, as a real process does. Like a real child's
// handle, `alive` holds the event loop open until the child ends: runBlenderAsync unrefs its own
// timers and relies on that (without it, Node 20 and 22 end the file while a run is pending).
function fakeChild({ stdout = "", stderr = "", code = 0, hang = false } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kills = [];
  const alive = setInterval(() => {}, 1000);
  for (const end of ["close", "error"]) child.once(end, () => clearInterval(alive));
  child.kill = (sig) => {
    child.kills.push(sig);
    setImmediate(() => child.emit("close", null, sig));
    return true;
  };
  if (!hang)
    setImmediate(() => {
      child.stdout.end(stdout);
      child.stderr.end(stderr);
      setTimeout(() => child.emit("close", code, null), 5);
    });
  return child;
}

test("runBlenderAsync: blenderArgs argv, absolute script path kept, PD_RESULT parsed", async () => {
  let seen = null;
  const spawn = (bin, args, opts) => {
    seen = { bin, args, opts };
    return fakeChild({ stdout: 'noise\nPD_RESULT {"ok":true,"out":"result.glb"}\n' });
  };
  const script = "C:\\pkg\\blender\\render.py";
  const r = await runBlenderAsync({ bin: BIN, script, args: ["C:\\stage dir"], spawn });
  assert.deepEqual(r, { ok: true, result: { ok: true, out: "result.glb" } });
  assert.equal(seen.bin, BIN);
  assert.deepEqual(seen.args, blenderArgs(script, ["C:\\stage dir"]));
  assert.equal(seen.opts.windowsHide, true);
});

test("runBlenderAsync: a non-zero exit, no PD_RESULT line and a reported failure all fail", async () => {
  const run = (o) => runBlenderAsync({ bin: "b", script: "s", spawn: () => fakeChild(o) });
  const exit = await run({ code: 1, stderr: "Traceback\nValueError: boom" });
  assert.equal(exit.ok, false);
  assert.match(exit.reason, /exited 1.*boom/);
  const silent = await run({ stdout: "done" });
  assert.equal(silent.ok, false);
  assert.match(silent.reason, /no PD_RESULT/);
  const failed = await run({ stdout: 'PD_RESULT {"ok":false,"error":"no meshes"}' });
  assert.deepEqual([failed.ok, failed.reason], [false, "no meshes"]);
});

test("runBlenderAsync: an abort kills the child it started and resolves cancelled", async () => {
  const child = fakeChild({ hang: true });
  const controller = new AbortController();
  const signal = controller.signal;
  const pending = runBlenderAsync({ bin: "b", script: "s", signal, spawn: () => child });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(child.kills, []);
  controller.abort();
  assert.deepEqual(await pending, { ok: false, reason: "cancelled" });
  assert.deepEqual(child.kills, ["SIGKILL"]);
  // An already-aborted signal never spawns.
  let spawned = false;
  const early = await runBlenderAsync({
    bin: "b",
    script: "s",
    signal: AbortSignal.abort(),
    spawn: () => {
      spawned = true;
      return fakeChild();
    },
  });
  assert.deepEqual([early, spawned], [{ ok: false, reason: "cancelled" }, false]);
});

test("runBlenderAsync: a timeout kills only its own child and says so", async () => {
  const child = fakeChild({ hang: true });
  const r = await runBlenderAsync({ bin: "b", script: "s", timeoutMs: 20, spawn: () => child });
  assert.equal(r.ok, false);
  assert.match(r.reason, /timed out/);
  assert.deepEqual(child.kills, ["SIGKILL"]);
});

test("runBlenderAsync: a spawn error resolves (never rejects) with the reason", async () => {
  const child = fakeChild({ hang: true });
  setImmediate(() =>
    child.emit("error", Object.assign(new Error("spawn b ENOENT"), { code: "ENOENT" })),
  );
  const r = await runBlenderAsync({ bin: "b", script: "s", spawn: () => child });
  assert.equal(r.ok, false);
  assert.match(r.reason, /did not run.*ENOENT/);
});
