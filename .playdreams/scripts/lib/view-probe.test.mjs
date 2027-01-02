// A34: read-only views must not mutate domain state. One Godot process digests the state, opens and
// closes each declared view, digests again; any change names the view. The Godot side is the save
// probe's `views` phase (scripts/godot/save_probe.gd); here the harness side runs on a fake Godot.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./test-tmp.mjs";
import {
  readViewProbeConfig,
  runViewProbe,
  viewInvarianceVerdict,
  viewProbeArgs,
} from "./view-probe.mjs";

const VIEWS = {
  target: "/root/GameState",
  snapshot: "snapshot",
  viewTarget: "/root/Main/UI",
  open: "open_view",
  close: "close_view",
  views: ["stats", "collection"],
};

test("readViewProbeConfig: declared views; target/snapshot fall back to the save probe's", () => {
  assert.equal(readViewProbeConfig(null).ok, false);
  assert.equal(readViewProbeConfig({ persistence: {} }).ok, false);
  assert.deepEqual(readViewProbeConfig({ persistence: { readOnlyViews: VIEWS } }).probe, VIEWS);
  const { target, snapshot, ...rest } = VIEWS;
  const cfg = {
    persistence: { saveProbe: { target, snapshot, save: "s", load: "l" }, readOnlyViews: rest },
  };
  assert.deepEqual(readViewProbeConfig(cfg).probe, VIEWS);
  for (const bad of [
    { ...VIEWS, views: [] },
    { ...VIEWS, views: ["ok", "bad,name"] },
    { ...VIEWS, open: "open view" },
    { ...VIEWS, target: "GameState" },
  ])
    assert.equal(readViewProbeConfig({ persistence: { readOnlyViews: bad } }).ok, false);
});

test("viewProbeArgs: the save probe's script in phase=views, every hook after the bare --", () => {
  const args = viewProbeArgs({
    projectDir: "/p",
    probeGd: "/h/save_probe.gd",
    runId: "r1",
    outPath: "/o.json",
    probe: VIEWS,
  });
  assert.deepEqual(args.slice(0, 6), [
    "--headless",
    "--path",
    "/p",
    "--script",
    "/h/save_probe.gd",
    "--",
  ]);
  for (const a of [
    "--phase=views",
    "--run-id=r1",
    "--out=/o.json",
    "--target=/root/GameState",
    "--snapshot=snapshot",
    "--view-target=/root/Main/UI",
    "--open=open_view",
    "--close=close_view",
    "--views=stats,collection",
  ])
    assert.ok(args.includes(a), a);
});

test("viewInvarianceVerdict: unchanged -> true, a changed view -> false naming it, gaps -> null", () => {
  const ok = { ok: true, digest: "d0", views: { stats: "d0", collection: "d0" } };
  assert.equal(viewInvarianceVerdict(ok, VIEWS.views).invariant, true);
  const bad = viewInvarianceVerdict(
    { ...ok, views: { stats: "d0", collection: "d1" } },
    VIEWS.views,
  );
  assert.equal(bad.invariant, false);
  assert.deepEqual(bad.changed, ["collection"]);
  assert.equal(viewInvarianceVerdict({ ok: false, reason: "x" }, VIEWS.views).invariant, null);
  const missing = viewInvarianceVerdict({ ...ok, views: { stats: "d0" } }, VIEWS.views);
  assert.equal(missing.invariant, null);
  assert.match(missing.reason, /collection/);
});

function fakeGodot(file, code = 0) {
  const calls = [];
  const spawnFn = (_bin, args, opts) => {
    calls.push({ args, env: opts?.env });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const arg = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
    setImmediate(() => {
      if (arg("phase")) writeFileSync(arg("out"), JSON.stringify(file(arg("run-id"))));
      child.emit("close", arg("phase") ? code : 0);
    });
    return child;
  };
  return { spawnFn, calls };
}

function run(file) {
  const projectDir = makeTempDir("view-probe-proj-");
  mkdirSync(path.join(projectDir, ".godot"), { recursive: true });
  const g = fakeGodot(file);
  const dir = makeTempDir("view-probe-user-");
  return runViewProbe({
    godotBin: "godot",
    projectDir,
    probe: VIEWS,
    runId: "rid",
    userDirFn: () => ({ dir, env: { APPDATA: dir }, info: { enabled: true }, platform: "win32" }),
    spawnFn: g.spawnFn,
  }).then((r) => ({ r, g }));
}

test("runViewProbe: one isolated process; a view that bumps the state fails", async () => {
  const { r, g } = await run((rid) => ({
    runId: rid,
    phase: "views",
    digest: "d0",
    views: { stats: "d0", collection: "d9" },
  }));
  assert.equal(r.invariant, false);
  assert.equal(r.ok, false);
  assert.deepEqual(r.changed, ["collection"]);
  const probeCall = g.calls.find((c) => c.args.includes("--phase=views"));
  assert.ok(probeCall.env?.APPDATA, "the probe runs on the isolated user://");
});

test("runViewProbe: unchanged views pass; another run's file is unverifiable", async () => {
  const pass = await run((rid) => ({
    runId: rid,
    phase: "views",
    digest: "d0",
    views: { stats: "d0", collection: "d0" },
  }));
  assert.equal(pass.r.invariant, true);
  assert.equal(pass.r.ok, true);
  const stale = await run(() => ({ runId: "old", phase: "views", digest: "d0", views: {} }));
  assert.equal(stale.r.invariant, null);
  assert.match(stale.r.reason, /stale/);
});

test("run-save-probe --views: the flag is accepted and selects the views mode", async () => {
  const { SAVE_PROBE_CLI_SPEC, probeMode } = await import("../run-save-probe.mjs");
  assert.ok(SAVE_PROBE_CLI_SPEC.booleans.includes("views"));
  assert.equal(probeMode(["--views"]), "views");
  assert.equal(probeMode([]), "save");
});
