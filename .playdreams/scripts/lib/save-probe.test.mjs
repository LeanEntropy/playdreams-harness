import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  readPhaseResult,
  readSaveProbeConfig,
  runSaveProbe,
  saveProbeArgs,
  saveProbeVerdict,
} from "./save-probe.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const PROBE = {
  target: "/root/SaveManager",
  snapshot: "snap",
  save: "save_game",
  load: "load_game",
  mutate: "bump",
};

// ---- config contract ----

test("readSaveProbeConfig: absent hooks are no probe (never a pass)", () => {
  assert.equal(readSaveProbeConfig(null).ok, false);
  assert.equal(readSaveProbeConfig({ persistence: {} }).ok, false);
});

test("readSaveProbeConfig: accepts autoload and res:// targets, rejects junk", () => {
  assert.deepEqual(readSaveProbeConfig({ persistence: { saveProbe: PROBE } }).probe, PROBE);
  const res = { ...PROBE, target: "res://tests/save_hooks.gd" };
  delete res.mutate;
  assert.deepEqual(readSaveProbeConfig({ persistence: { saveProbe: res } }).probe, res);
  for (const bad of [
    { ...PROBE, target: "SaveManager" },
    { ...PROBE, load: undefined },
    { ...PROBE, save: "save game()" },
    { ...PROBE, mutate: 3 },
  ])
    assert.equal(readSaveProbeConfig({ persistence: { saveProbe: bad } }).ok, false);
});

test("saveProbeArgs: probe args follow a bare --", () => {
  const a = saveProbeArgs({
    projectDir: "/p",
    probeGd: "/h/s.gd",
    phase: "load",
    runId: "r1",
    outPath: "/o.json",
    probe: PROBE,
  });
  const sep = a.indexOf("--");
  assert.equal(a[a.indexOf("--script") + 1], "/h/s.gd");
  assert.ok(sep > 0);
  for (const x of [
    "--phase=load",
    "--run-id=r1",
    "--out=/o.json",
    "--target=/root/SaveManager",
    "--mutate=bump",
  ])
    assert.ok(a.indexOf(x) > sep, x);
});

// ---- phase reading (stale / error / clean) ----

function phaseFile(obj) {
  const dir = makeTempDir("save-probe-phase-");
  const outPath = path.join(dir, "o.json");
  if (obj) writeFileSync(outPath, JSON.stringify(obj));
  return { outPath, existsFn: existsSync, readFileFn: (p) => readFileSync(p, "utf8") };
}

test("readPhaseResult: missing file, stale run id, probe error, runtime error are unusable", () => {
  const base = { phase: "load", runId: "r1", code: 0, output: "" };
  assert.equal(readPhaseResult({ ...base, ...phaseFile(null) }).ok, false);
  const stale = readPhaseResult({
    ...base,
    ...phaseFile({ runId: "old", phase: "load", digest: "d" }),
  });
  assert.match(stale.reason, /stale/);
  assert.equal(
    readPhaseResult({ ...base, ...phaseFile({ runId: "r1", phase: "save", digest: "d" }) }).ok,
    false,
  );
  assert.match(
    readPhaseResult({
      ...base,
      ...phaseFile({ runId: "r1", phase: "load", error: "hook_missing" }),
    }).reason,
    /hook_missing/,
  );
  const err = readPhaseResult({
    ...base,
    output: "SCRIPT ERROR: boom",
    ...phaseFile({ runId: "r1", phase: "load", digest: "d" }),
  });
  assert.match(err.reason, /runtime error/);
  const ok = readPhaseResult({
    ...base,
    ...phaseFile({ runId: "r1", phase: "load", digest: "d" }),
  });
  assert.deepEqual(ok, { phase: "load", ok: true, digest: "d" });
});

// ---- verdict mapping ----

test("saveProbeVerdict: equal -> true, differs -> false, unverifiable -> null", () => {
  const a = { ok: true, digest: "S", freshDigest: "F" };
  assert.equal(saveProbeVerdict(a, { ok: true, digest: "S" }).savePersistedWithinRun, true);
  assert.equal(saveProbeVerdict(a, { ok: true, digest: "F" }).savePersistedWithinRun, false);
  assert.equal(saveProbeVerdict(a, { ok: false, reason: "x" }).savePersistedWithinRun, null);
  assert.equal(saveProbeVerdict({ ok: false, reason: "x" }, null).savePersistedWithinRun, null);
  // Saved state == fresh boot: a lost save reads back identical, so equality proves nothing.
  const same = saveProbeVerdict(
    { ok: true, digest: "F", freshDigest: "F" },
    { ok: true, digest: "F" },
  );
  assert.equal(same.savePersistedWithinRun, null);
});

// ---- orchestration with a fake Godot ----

// A fake Godot: import exits 0; each probe phase writes its digest file per `script(phase, args)`.
function fakeGodot(script, importCode = 0) {
  const calls = [];
  const spawnFn = (_bin, args, opts) => {
    calls.push({ args, env: opts?.env });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const arg = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
    setImmediate(() => {
      let code = args.includes("--import") ? importCode : 0;
      const phase = arg("phase");
      if (phase) {
        const res = script(phase, arg("run-id"));
        if (res?.file) writeFileSync(arg("out"), JSON.stringify(res.file));
        if (res?.stderr) child.stderr.emit("data", res.stderr);
        code = res?.code ?? 0;
      }
      child.emit("close", code);
    });
    return child;
  };
  return { spawnFn, calls };
}

function project() {
  const dir = makeTempDir("save-probe-proj-");
  mkdirSync(path.join(dir, ".godot"), { recursive: true });
  return dir;
}

function userDirFn() {
  const dir = makeTempDir("save-probe-user-");
  return {
    dir,
    env: { APPDATA: dir },
    info: { enabled: true, os: "win32", variable: "APPDATA" },
    platform: "win32",
  };
}

const go = (script) => {
  const g = fakeGodot(script);
  return runSaveProbe({
    godotBin: "godot",
    projectDir: project(),
    probe: PROBE,
    runId: "R",
    userDirFn,
    spawnFn: g.spawnFn,
  }).then((r) => ({ r, calls: g.calls }));
};

test("runSaveProbe: two processes, same isolated root, matching digests -> true", async () => {
  const { r, calls } = await go((phase, runId) =>
    phase === "save"
      ? { file: { runId, phase, freshDigest: "F", digest: "S" } }
      : { file: { runId, phase, digest: "S" } },
  );
  assert.equal(r.savePersistedWithinRun, true);
  assert.equal(r.ok, true);
  assert.equal(r.isolation.savePersistedWithinRun, true);
  assert.equal(calls.length, 3, "import + save process + load process");
  assert.equal(calls[1].env.APPDATA, calls[2].env.APPDATA, "both phases share the isolated root");
});

test("runSaveProbe: reload reconstructs a different state -> false", async () => {
  const { r } = await go((phase, runId) =>
    phase === "save"
      ? { file: { runId, phase, freshDigest: "F", digest: "S" } }
      : { file: { runId, phase, digest: "F" } },
  );
  assert.equal(r.savePersistedWithinRun, false);
  assert.equal(r.isolation.savePersistedWithinRun, false);
});

test("runSaveProbe: a leftover digest from another run is never read as this run's -> null", async () => {
  const { r } = await go((phase, runId) =>
    phase === "save"
      ? { file: { runId, phase, freshDigest: "F", digest: "S" } }
      : { file: { runId: "old", phase, digest: "S" } },
  );
  assert.equal(r.savePersistedWithinRun, null);
});

test("runSaveProbe: missing hook / load crash / no mutation -> null, load phase skipped when pointless", async () => {
  const hook = await go((phase, runId) => ({
    file: { runId, phase, error: "hook_missing:save=save_game" },
    code: 1,
  }));
  assert.equal(hook.r.savePersistedWithinRun, null);
  assert.equal(hook.calls.length, 2, "no load process after a failed save phase");
  const crash = await go((phase, runId) =>
    phase === "save"
      ? { file: { runId, phase, freshDigest: "F", digest: "S" } }
      : { file: { runId, phase, digest: "S" }, stderr: "SCRIPT ERROR: x\n" },
  );
  assert.equal(crash.r.savePersistedWithinRun, null);
  const flat = await go((phase, runId) => ({
    file: { runId, phase, freshDigest: "F", digest: "F" },
  }));
  assert.equal(flat.r.savePersistedWithinRun, null);
  assert.equal(flat.calls.length, 2);
});

test("runSaveProbe: an incomplete import is unverifiable and spawns no probe", async () => {
  const g = fakeGodot(() => ({}), 1);
  const r = await runSaveProbe({
    godotBin: "godot",
    projectDir: project(),
    probe: PROBE,
    runId: "R",
    userDirFn,
    spawnFn: g.spawnFn,
  });
  assert.equal(r.status, "import_unverifiable");
  assert.equal(r.savePersistedWithinRun, null);
  assert.equal(g.calls.length, 1);
});

// ---- CLI: exit mapping + record ----

test("run-save-probe: only a measured true exits 0; the record keeps smoke/capture as they were", async () => {
  const { recordSaveProbe, saveProbeExit } = await import("../run-save-probe.mjs");
  const { EXIT } = await import("../verdict.mjs");
  assert.equal(saveProbeExit(true), EXIT.pass);
  assert.equal(saveProbeExit(false), EXIT.fail);
  assert.equal(saveProbeExit(null), EXIT.unverifiable);
  assert.equal(saveProbeExit(undefined), EXIT.unverifiable);
  const root = makeTempDir("save-probe-root-");
  const isolation = { enabled: true, os: "win32", savePersistedWithinRun: true };
  const w = recordSaveProbe({ isolation }, { repoRoot: root, projectDir: "/x/Game" });
  assert.equal(w.ok, true);
  assert.equal(w.entry.project, "Game");
  assert.equal(w.entry.savePersistedWithinRun, true);
  assert.equal(w.entry.smokeOk, null);
  assert.equal(recordSaveProbe({}, { repoRoot: root, projectDir: "/x/Game" }), null);
});
