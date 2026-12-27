// "Done" needs proof at the command itself (set-feature --status done, set-stage --to done), and an
// owner's --unverified close is respected at turn end and labelled wherever the feature is shown.
// Synthetic projects; the CLI runs for real, the turn-end gate in-process.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runVerifyGate } from "../hooks/verify-feature-gate.mjs";
import { resumeFeatureState } from "./feature-start.mjs";
import { stampFreshness } from "./feature-verify-record.mjs";
import { colourPng, fixtureProject } from "./lib/reference-stage-fixture.mjs";
import { recordPendingReview, recordReviewOnStop } from "./lib/review-findings.mjs";
import { recordImplDispatch } from "./lib/test-first-store.mjs";
import { engineFreeEnv, makeTempDir } from "./lib/test-tmp.mjs";
import { FEATURE_VERIFY, SCOPE_STATE } from "./paths.mjs";
import { evaluateReleasePolicy } from "./release-policy.mjs";
import { statusReport, summarizeState } from "./scope-state.mjs";

const CLI = fileURLToPath(new URL("./scope-state.mjs", import.meta.url));
const GODOT = process.execPath; // any program that exists: nothing here starts it
const WHY = "The build machine is down, ship it.";
const PROGRESS = { found: true, screens: 1, stateDelta: true };
const NOT_VERIFIED = /done, not verified/;

/** The real CLI and the turn-end gate on `root`. `godot: null` is a machine with no Godot. */
function drive(root) {
  const cli = (args, { godot = GODOT } = {}) => {
    const env = { ...engineFreeEnv(root), HARNESS_TELEMETRY: "none" };
    if (godot) env.GODOT_BIN = godot;
    return spawnSync(process.execPath, [CLI, ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
    });
  };
  const done = (args = [], o) => cli(["set-feature", "--status", "done", ...args], o);
  const finish = (args = [], o) => cli(["set-stage", "--to", "done", ...args], o);
  const turn = (o = {}) =>
    runVerifyGate({ cwd: root, env: { GODOT_BIN: GODOT }, onPath: () => null, ...o });
  return { cli, done, finish, turn };
}

function project({
  engine = "godot",
  lane = "production",
  stage = "implementation",
  feature,
} = {}) {
  const root = makeTempDir("done-proof-");
  const w = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    const raw = typeof body === "string" || Buffer.isBuffer(body);
    writeFileSync(join(root, rel), raw ? body : JSON.stringify(body));
  };
  w(".playdreams/config.json", { engine, gameDir: "." });
  if (engine === "godot") w("project.godot", "[application]\n");
  if (engine === "unity") w("ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.0.1f1\n");
  w("main.gd", "extends Node\n");
  w("shots/cap.png", colourPng(1));
  const f = { id: "F1", status: "reviewed", startedAt: "2020-01-01T00:00:00.000Z", ...feature };
  w(SCOPE_STATE, { lane, stage, engine: { engine, engineGate: "resolved" }, feature: f });
  const ledger = () => JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
  const stamp = (r, extra) => stampFreshness(r, { featureId: "F1", root, ...extra });
  // The three records as the runners stamp them, on the code as it is now.
  const prove = (patch = {}) => {
    const png = join(root, "shots", "cap.png");
    const smoke = stamp({ ok: true, progress: PROGRESS });
    const capture = stamp({ pngPath: png }, { pngPath: png });
    w(FEATURE_VERIFY, { smoke, tests: stamp({ ok: true }), capture, ...patch });
  };
  const failed = (r = {}) => stamp({ ok: false, ...r });
  return { root, w, ledger, stamp, prove, failed, ...drive(root) };
}

/** Every file under root with its content: "asking saves nothing" means this does not change. */
function snapshot(root) {
  const out = {};
  for (const e of readdirSync(root, { recursive: true, withFileTypes: true }))
    if (e.isFile()) {
      const p = join(e.parentPath, e.name);
      out[relative(root, p)] = readFileSync(p).toString("base64");
    }
  return out;
}

const release = (root) => evaluateReleasePolicy({ root, track: "internal", stage: "export" });

// ── table 1: what decides at the command, the turn end and the release check ──
test("proof missing: done is refused, names what to run, and changes nothing", () => {
  const { root, done, ledger } = project();
  const before = snapshot(root);
  for (let i = 0; i < 3; i++) {
    const r = done();
    assert.equal(r.status, 1, `refused every time (run ${i + 1}): ${r.stdout}`);
    assert.match(r.stderr, /smoke: no record[\s\S]*tests: no record[\s\S]*capture: no record/);
    assert.match(r.stderr, /run-smoke\.mjs[\s\S]*--record-tests[\s\S]*run-capture\.mjs/);
    assert.match(r.stderr, /! node \S*scope-state\.mjs set-feature --status done --unverified/);
  }
  assert.equal(ledger().feature.status, "reviewed");
  assert.deepEqual(snapshot(root), before, "asking for a verdict saves nothing");
});

test("proof failed or outdated: refused every time, saving nothing", () => {
  const failing = project();
  failing.prove({ smoke: failing.failed({ status: "hollow" }) });
  const edited = project();
  edited.prove();
  edited.w("main.gd", "extends Node2D\n");
  for (const [p, why] of [
    [failing, /smoke: recorded ok:false/],
    [edited, /before the code last changed/],
  ]) {
    const before = snapshot(p.root);
    for (let i = 0; i < 2; i++) {
      const r = p.done();
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, why);
    }
    assert.deepEqual(snapshot(p.root), before);
  }
});

test("proof complete and current: closes; the turn end is silent; release is as today", () => {
  const { root, prove, done, ledger, turn } = project();
  prove();
  const r = done();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(ledger().feature.status, "done");
  assert.equal(ledger().verifyOverrides, undefined);
  assert.deepEqual(turn(), { block: false });
  assert.deepEqual([release(root).ok, release(root).warnings], [true, []]);
  assert.doesNotMatch(summarizeState(ledger()), NOT_VERIFIED);
});

test("a green smoke with no recorded progress is not enough for the command", () => {
  const { w, stamp, prove, done, turn, ledger } = project();
  prove({ smoke: stamp({ ok: true }) });
  const r = done();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /smoke: .*progress/);
  assert.doesNotMatch(r.stderr, /capture:|tests:/);
  // The turn end keeps today's result for a feature that is already done.
  w(SCOPE_STATE, { ...ledger(), feature: { ...ledger().feature, status: "done" } });
  assert.equal(turn().block, false);
});

test("--unverified: closes, records what was missing in the same save, warns and never blocks", () => {
  const { root, done, ledger, turn } = project();
  const r = done(["--unverified", WHY]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, NOT_VERIFIED);
  const s = ledger();
  assert.equal(s.feature.status, "done");
  assert.match(s.verifyOverrides[0].codeVersion, /^[0-9a-f]{16}$/);
  assert.deepEqual(s.verifyOverrides, [
    {
      feature: "F1",
      round: s.feature.startedAt,
      codeVersion: s.verifyOverrides[0].codeVersion,
      findings: ["smoke:missing", "tests:missing", "capture:missing"],
      reason: WHY,
      at: s.updatedAt,
    },
  ]);
  for (let i = 0; i < 2; i++) {
    const t = turn();
    assert.equal(t.block, false);
    assert.match(t.warning, /F1 is done, not verified/);
  }
  assert.match(summarizeState(s), /feature=F1:done, not verified/);
  assert.match(statusReport(s), /feature: F1 \(done, not verified.*build machine is down/);
  const p = release(root);
  assert.equal(p.ok, true, "the label adds no release block");
  assert.match(p.reason, /WARNING: feature F1 is done, not verified/);
});

test("--unverified needs words, and is not recorded when the proof is complete", () => {
  const bad = project();
  for (const args of [[], ["  "], ["--reason", "x"]]) {
    const r = bad.done(["--unverified", ...args]);
    assert.equal(r.status, 1, JSON.stringify(args));
    assert.match(r.stderr, /needs a reason/);
  }
  assert.equal(bad.ledger().feature.status, "reviewed");
  const good = project();
  good.prove();
  const r = good.done(["--unverified", WHY]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /--unverified was not needed/);
  assert.equal(good.ledger().verifyOverrides, undefined);
});

test("after --unverified, an edit alone never stops the turn", () => {
  const { done, turn, w, prove } = project();
  assert.equal(done(["--unverified", WHY]).status, 0);
  w("main.gd", "extends Node2D\n");
  assert.equal(turn().block, false);
  // The accepted sections ran later, then the code moved on: still no current proof, as accepted.
  prove({ tests: null });
  w("main.gd", "extends Node3D\n");
  assert.equal(turn().block, false);
});

test("after --unverified, a new kind of failure stops the turn once per code version", () => {
  const { root, done, turn, w, prove, failed } = project();
  assert.equal(done(["--unverified", WHY]).status, 0);
  prove({ smoke: failed({ status: "ran" }) });
  assert.equal(turn({ stopHookActive: true }).block, true, "the loop guard does not spend it");
  const t = turn();
  assert.equal(t.block, true);
  assert.match(t.payload.reason, /new problem[\s\S]*smoke: recorded ok:false/);
  const again = turn();
  assert.equal(again.block, false, "the same code version is not stopped twice");
  assert.match(again.warning, NOT_VERIFIED);
  assert.match(release(root).reason, NOT_VERIFIED, "the label stays");
  w("main.gd", "extends Node2D\n");
  assert.equal(turn().block, true, "new code: once more");
  assert.equal(turn().block, false);
});

test("a failure the owner already accepted is not new; another section's is", () => {
  const { done, turn, prove, failed } = project();
  prove({ smoke: failed() });
  assert.equal(done(["--unverified", WHY]).status, 0);
  assert.equal(turn().block, false);
  prove({ smoke: failed(), tests: failed() });
  assert.match(turn().payload.reason, /tests: recorded ok:false/);
});

test("after --unverified, full proof removes the label; a smoke without progress does not", () => {
  const { root, stamp, done, turn, prove, ledger } = project();
  assert.equal(done(["--unverified", WHY]).status, 0);
  prove({ smoke: stamp({ ok: true }) });
  assert.equal(turn().block, false);
  assert.match(summarizeState(ledger()), NOT_VERIFIED);
  prove();
  assert.deepEqual(turn(), { block: false }, "silent, like any proven feature");
  const s = ledger();
  assert.ok(s.verifyOverrides[0].verifiedAt, "the entry is kept as history");
  assert.doesNotMatch(summarizeState(s) + statusReport(s), NOT_VERIFIED);
  assert.deepEqual(release(root).warnings, []);
});

test("after --unverified, a new fix round is back to the normal rules", () => {
  const { root, w, done, turn, ledger, cli } = project();
  assert.equal(done(["--unverified", WHY]).status, 0);
  w(SCOPE_STATE, resumeFeatureState(ledger(), "F1"));
  assert.doesNotMatch(summarizeState(ledger()), NOT_VERIFIED);
  assert.deepEqual(release(root).warnings, []);
  assert.equal(cli(["set-feature", "--status", "reviewed"]).status, 0);
  assert.equal(done().status, 1, "the old override does not cover the new round");
  w(SCOPE_STATE, { ...ledger(), feature: { ...ledger().feature, status: "done" } });
  for (let i = 0; i < 2; i++) assert.equal(turn().block, true);
});

test("the label of an earlier feature stays in the panel and the release check", () => {
  const { root, w, done, ledger } = project();
  assert.equal(done(["--unverified", WHY]).status, 0);
  w(SCOPE_STATE, { ...ledger(), feature: { id: "F2", status: "built" } });
  assert.match(statusReport(ledger()), /F1.*done, not verified/);
  assert.match(release(root).reason, /feature F1 is done, not verified/);
});

test("a feature done before this version: the turn end is as today", () => {
  const { turn } = project({ feature: { status: "done" } });
  for (let i = 0; i < 2; i++) {
    const t = turn();
    assert.equal(t.block, true);
    assert.match(t.payload.reason, /^Feature marked done but verification is incomplete/);
  }
});

// ── set-stage --to done asks the same question ──
test("set-stage --to done: refused without proof, closes with it, honours --unverified", () => {
  for (const status of ["done", "reviewed"]) {
    const p = project({ feature: { status } });
    const before = snapshot(p.root);
    const r = p.finish();
    assert.equal(r.status, 1, `${status}: ${r.stdout}`);
    assert.match(r.stderr, /set-stage --to done --unverified/);
    assert.deepEqual(snapshot(p.root), before);
    p.prove();
    assert.equal(p.finish().status, 0);
    assert.equal(p.ledger().stage, "done");
  }
  const p = project({ feature: { status: "done" } });
  assert.equal(p.finish(["--unverified", WHY]).status, 0);
  assert.equal(p.ledger().verifyOverrides[0].reason, WHY);
  assert.equal(p.turn().block, false);
  const none = project({ feature: { id: null, status: null } });
  assert.equal(none.finish().status, 0, "no feature: nothing to prove, as today");
});

test("set-stage --to done: a feature the owner closed unverified is not asked about twice", () => {
  const { done, finish, prove, failed, ledger } = project();
  assert.equal(done(["--unverified", WHY]).status, 0);
  prove({ smoke: failed() });
  assert.equal(finish().status, 1, "a new kind of failure still refuses");
  prove({ smoke: null });
  const r = finish();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, NOT_VERIFIED);
  assert.match(summarizeState(ledger()), NOT_VERIFIED);
});

test("a reference project finishes only through its completion check, or the owner's words", () => {
  const passed = drive(fixtureProject("route-complete").root).finish();
  assert.equal(passed.status, 0, passed.stderr);
  const { root } = fixtureProject("feature-complete"); // no route result yet
  const p = drive(root);
  const before = snapshot(root);
  const r = p.finish();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /reference-route\.mjs/);
  assert.deepEqual(snapshot(root), before);
  const closed = p.finish(["--unverified", WHY]);
  assert.equal(closed.status, 0, closed.stderr);
  const t = p.turn();
  assert.equal(t.block, false);
  assert.match(t.warning, NOT_VERIFIED);
});

// ── table 2: cases that must stay as they are ──
test("art-only install: it has no turn-end gate, so done asks for nothing", () => {
  const { w, done, ledger } = project();
  w(".playdreams/config.json", { engine: "godot", gameDir: ".", installProfile: "art" });
  assert.equal(done().status, 0);
  assert.equal(ledger().feature.status, "done");
});

test("prototype: done needs no proof", () => {
  const { done, ledger, finish } = project({ lane: "prototype" });
  const r = done();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.equal(ledger().feature.status, "done");
  assert.equal(finish().status, 0);
});

test("no Godot program: done succeeds and says it could not be verified", () => {
  const { root, done, ledger } = project();
  const r = done([], { godot: null });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /could not be verified.*no Godot binary/);
  assert.equal(ledger().feature.status, "done");
  assert.equal(
    existsSync(join(root, FEATURE_VERIFY)),
    false,
    "saving that record is for the turn end",
  );
});

test("a wrong Godot setting refuses and is named, even with full proof", () => {
  const { root, prove, done } = project();
  prove();
  const r = done([], { godot: join(root, "missing", "godot.exe") });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /GODOT_BIN/);
  const p = project();
  p.prove();
  p.w(".env", `PUBLISHER_ENV_FILE=${join(p.root, "nowhere", "keys")}\n`);
  const q = p.done([], { godot: null });
  assert.equal(q.status, 1);
  assert.match(q.stderr, /PUBLISHER_ENV_FILE/, "the setting the turn end already names");
});

test("Unity test-first: shows the existing notice and does not refuse for it", () => {
  const { root, stamp, prove, done } = project({ engine: "unity" });
  recordImplDispatch(root, "F1");
  prove({ smoke: stamp({ ok: true }) }); // a Unity record carries no progress
  const r = done();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /test-first: not verified, no Unity runner/);
  const bad = project({ engine: "unity" }).done();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unity-verify-record\.mjs/);
});

test("an open rejection keeps its own override; --unverified does not cover it", () => {
  const { root, done, ledger } = project();
  recordPendingReview(root, "review", { features: ["F1"] });
  recordReviewOnStop(root, "review", ["Verdict: fail"]);
  const r = done(["--unverified", WHY]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /open rejection/);
  assert.equal(done(["--override-rejection", "known issue"]).status, 1, "proof is still owed");
  assert.equal(done(["--override-rejection", "known issue", "--unverified", WHY]).status, 0);
  assert.equal(ledger().rejectionOverrides.length, 1);
  assert.equal(ledger().verifyOverrides.length, 1);
});
