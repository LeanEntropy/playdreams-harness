import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { stampFreshness, writeVerifyRecord } from "../scripts/feature-verify-record.mjs";
import { recordJenVerdict } from "../scripts/jen-verdict.mjs";
import { colourPng, fixtureProject } from "../scripts/lib/reference-stage-fixture.mjs";
import { recordImplDispatch } from "../scripts/lib/test-first-store.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { FEATURE_VERIFY, SCOPE_STATE } from "../scripts/paths.mjs";
import { evaluateReleasePolicy } from "../scripts/release-policy.mjs";
import { initState } from "../scripts/scope-state.mjs";
import { sourceRevision } from "../scripts/source-fingerprint.mjs";
import { stampUiBaseline } from "../scripts/ui-baseline.mjs";
import { uiSnapshot } from "../scripts/ui-digest.mjs";
import {
  blockPayload,
  gateDecision,
  runVerifyGate,
  unityProjectPresent,
} from "./verify-feature-gate.mjs";

// Decision matrix: the gate runs ONLY for an explicit production impl-feature
// completion. Without Godot the verdict is explicit and non-blocking.
test("runs only for production + implementation + feature done + godot present", () => {
  const base = {
    lane: "production",
    stage: "implementation",
    featureStatus: "done",
    godotPresent: true,
  };
  assert.equal(gateDecision(base).run, true);
});

test("skips docs/prototype/non-impl/mid-feature and flags missing Godot", () => {
  const ok = {
    lane: "production",
    stage: "implementation",
    featureStatus: "done",
    godotPresent: true,
  };
  assert.equal(gateDecision({ ...ok, lane: "prototype" }).run, false);
  assert.equal(gateDecision({ ...ok, stage: "gdd" }).run, true, "every stage is checked");
  assert.equal(gateDecision({ ...ok, stage: "gdd", referenceProject: true }).run, false);
  const web = { ...ok, stage: "gdd", engine: "web", packageJsonPresent: true };
  assert.equal(gateDecision(web).run, false, "a web project keeps the implementation-only check");
  assert.equal(gateDecision({ ...ok, featureStatus: "built" }).run, false); // mid-feature
  assert.equal(gateDecision({ ...ok, featureStatus: null }).run, false); // docs-only
  assert.equal(gateDecision({ ...ok, godotPresent: false }).run, "unverifiable");
  assert.match(gateDecision({ ...ok, godotPresent: false }).reason, /godot/i);
});

test("blockPayload emits the Stop-hook block JSON with the missing list", () => {
  const p = blockPayload({
    ok: false,
    missing: ["smoke", "capture"],
    reason: "missing or failed: smoke, capture",
  });
  assert.equal(p.decision, "block");
  assert.match(p.reason, /smoke/);
  assert.match(p.reason, /capture/);
  assert.match(p.reason, /do not hand-write them/i, "the records are tool-authored");
});

// ── Task 2.8: the footage-gate remedy names the CORRECT player-driven producer per engine.
// `--run` launches a Godot scene and is Godot-only; every other engine feeds an idle burst to the
// authoritative `--frames` check. art-wired's engine-binding half (`--project <gameDir>`) is common.
test("footage-gate remedy names the engine's player-driven producer (godot --run; unity --frames)", () => {
  const v = { ok: false, missing: ["playerDriven", "artWired"], reason: "footage gates unmet" };

  const g = blockPayload(v, { engine: "godot" });
  assert.match(g.reason, /player-driven\.mjs --run --record/, "godot uses --run");
  assert.match(
    g.reason,
    /art-wired\.mjs .*--project <gameDir> --record/,
    "art-wired names --project <gameDir> --record",
  );

  const u = blockPayload(v, { engine: "unity" });
  assert.match(
    u.reason,
    /player-driven\.mjs --frames/,
    "unity uses --frames (no --run scene runner)",
  );
  assert.doesNotMatch(u.reason, /player-driven\.mjs --run/, "unity has no --run producer path");
  assert.match(
    u.reason,
    /art-wired\.mjs .*--project <gameDir> --record/,
    "art-wired names --project <gameDir> --record on unity too",
  );
});

test("footage-gate remedy is absent when no footage record is missing (non-footage build intact)", () => {
  const p = blockPayload(
    { ok: false, missing: ["smoke"], reason: "missing: smoke" },
    { engine: "unity" },
  );
  assert.doesNotMatch(p.reason, /footage-derived/, "a non-footage build owes no footage remedy");
  assert.doesNotMatch(p.reason, /player-driven\.mjs --frames/);
});

// ── B2: Unity gate activation. A Unity box has no GODOT_* vars, so the old Godot-only
// toolchain check made the gate SKIP on every Unity project — the record was written and
// never checked. The toolchain check is now engine-aware.

test("engine unity: the gate runs on a Unity project even with NO GODOT_* vars", () => {
  const base = { lane: "production", stage: "implementation", featureStatus: "done" };
  assert.equal(
    gateDecision({ ...base, engine: "unity", godotPresent: false, unityPresent: true }).run,
    true,
    "the Unity record is now actually checked",
  );
  const skip = gateDecision({ ...base, engine: "unity", godotPresent: true, unityPresent: false });
  assert.equal(skip.run, false, "no Unity project -> skip (never trap)");
  assert.match(skip.reason, /unity/i);
});

test("engine godot/unset needs Godot even with Unity on disk", () => {
  const base = { lane: "production", stage: "implementation", featureStatus: "done" };
  for (const engine of ["godot", undefined, null]) {
    assert.equal(
      gateDecision({ ...base, engine, godotPresent: true, unityPresent: false }).run,
      true,
    );
    assert.equal(
      gateDecision({ ...base, engine, godotPresent: false, unityPresent: true }).run,
      "unverifiable",
      "a Unity project on disk does NOT activate a godot-engine gate",
    );
  }
});

test("engine web still gates on package.json, unaffected by the unity branch", () => {
  const base = {
    lane: "production",
    stage: "implementation",
    featureStatus: "done",
    engine: "web",
  };
  assert.equal(gateDecision({ ...base, packageJsonPresent: true, godotPresent: false }).run, true);
  assert.equal(gateDecision({ ...base, packageJsonPresent: false, unityPresent: true }).run, false);
});

// ── the reference lane: an unknown engine is UNVERIFIABLE, never fail-open ───────────────────
test("gateDecision has no 'other engine means Godot' branch", () => {
  const base = {
    lane: "production",
    stage: "implementation",
    featureStatus: "done",
    godotPresent: true,
  };
  assert.equal(
    gateDecision({ ...base, engine: undefined }).run,
    true,
    "unset reads as the ledger's default, godot",
  );
  assert.equal(gateDecision({ ...base, engine: "unreal" }).run, false);
  assert.match(gateDecision({ ...base, engine: "unreal" }).reason, /unknown engine/);
  assert.equal(
    gateDecision({ ...base, engine: "unreal", referenceProject: true }).run,
    "unverifiable",
  );
});

test("reference project: an unknown engine blocks as UNVERIFIABLE on the per-feature path too (not only at stage done)", () => {
  const root = makeTempDir("vfg-unknown-");
  mkdirSync(path.join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    path.join(root, ".playdreams/config.json"),
    JSON.stringify({ engine: "unreal", gameDir: "Game", gameDirMode: "subdir" }),
  );
  const s = initState({ name: "R", mode: "reference", lane: "production" });
  s.stage = "implementation";
  // Engine gate RESOLVED so this exercises the unsupported CONFIG engine, not the gate check (C1).
  s.engine = { engineGate: "resolved", engine: "unreal" };
  s.feature = { id: "F-1", title: "t", status: "done", fixAttempts: 0, fixBudget: 3 };
  writeFileSync(path.join(root, SCOPE_STATE), JSON.stringify(s));
  const r = runVerifyGate({ cwd: root, env: { GODOT_BIN: "godot" } });
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /UNVERIFIABLE.*select-engine/s);
  rmSync(root, { recursive: true, force: true });
});

test("a reference project whose verifier THROWS blocks (stop-dispatch must not see an exception)", () => {
  const root = makeTempDir("vfg-throw-");
  mkdirSync(path.join(root, ".playdreams/var/reference"), { recursive: true });
  mkdirSync(path.join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    path.join(root, ".playdreams/config.json"),
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );
  const s = initState({ name: "R", mode: "reference", lane: "production" });
  s.stage = "done";
  s.engine = { engineGate: "resolved", engine: "godot" }; // resolved so the walk reaches the throwing verifier
  writeFileSync(path.join(root, SCOPE_STATE), JSON.stringify(s));
  // A corrupt feature record and a route.json whose buildManifest is a non-iterable object: the
  // fingerprint walk throws inside the guarded block, and the gate must convert that to a block.
  writeFileSync(path.join(root, ".playdreams/var/state/feature-verify.json"), "{not json");
  writeFileSync(
    path.join(root, ".playdreams/var/reference/route.json"),
    JSON.stringify({ buildManifest: { not: "an array" } }),
  );
  let r;
  assert.doesNotThrow(() => {
    r = runVerifyGate({ cwd: root, env: {} });
  });
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /UNVERIFIABLE/);
  rmSync(root, { recursive: true, force: true });
});

// ── terra I1 / Task 1.7: the per-feature turn-end binds the runtime evidence to the source. A game
// code edit after valid records rolls the capture's recorded revision stale, and the capture is BOUND
// to the tree that rendered it — so the turn is blocked with the precise STALE message (a record with
// no provenance would fall through to requireStage's generic freshness instead).
test("reference project: valid+fresh records pass the turn-end; a game-code edit afterwards blocks STALE", () => {
  const ctx = fixtureProject("feature-complete"); // stage=implementation, feature done, records fresh
  const env = { GODOT_BIN: "godot" };
  const pass = runVerifyGate({ cwd: ctx.root, env });
  assert.equal(pass.block, false, "a fully-verified, fresh feature ends the turn cleanly");

  // Edit game code AFTER the evidence was recorded — the recorded source revision no longer matches.
  writeFileSync(
    path.join(ctx.root, "Game/main.gd"),
    "extends Node2D # edited after the runtime evidence\n",
  );
  const blocked = runVerifyGate({ cwd: ctx.root, env });
  assert.equal(blocked.block, true, "an edit after the evidence must not end the turn green");
  assert.match(blocked.payload.reason, /STALE — the capture depicts revision/);
  rmSync(ctx.root, { recursive: true, force: true });
});

// ── terra R3: the package.json presence check must resolve under the CONFIGURED game root, not the
// repo root. A web reference project with config.gameDir "Game" + Game/package.json (and no root
// package.json) was read as "no package.json — skipping", so a stale source edit reached turn-end
// with NO freshness check. The gate must find the nested package.json, run, and block the stale edit.
test("reference web project with a nested Game/package.json: gate runs; a stale source edit blocks", () => {
  const root = makeTempDir("vfg-web-nested-");
  const w = (rel, body) => {
    mkdirSync(path.join(root, rel, ".."), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  // gameDir "Game"; package.json lives UNDER Game/ (the web marker), NOT at the repo root.
  w(
    ".playdreams/config.json",
    JSON.stringify({ engine: "web", gameDir: "Game", gameDirMode: "subdir" }),
  );
  w("Game/package.json", JSON.stringify({ name: "g", type: "module" }));
  w("Game/src/main.ts", "export const boot = () => {};\n");

  // The evidence + design the earlier stages require (mirrors the Godot fixture's evidence/design).
  const cite = { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 };
  w(
    ".playdreams/var/reference/measurements.json",
    JSON.stringify({
      schemaVersion: 2,
      measurements: [
        {
          id: "M-001",
          what: "HUD band top",
          value: 120,
          kind: "layout",
          aspect: "20:9",
          resolution: "1080x2400",
          citation: cite,
          evidenceImage: "evidence/M-001.png",
        },
      ],
    }),
  );
  w(
    ".playdreams/var/reference/absence-list.json",
    JSON.stringify({
      schemaVersion: 1,
      dimension: "2d",
      sweepFps: 30,
      extraction: "clip1-native-30fps",
      screens: [{ id: "gameplay", citation: cite }],
      gaps: [
        {
          id: "tray-capacity",
          question: "how many slots?",
          limitKind: "coverage",
          remedy: "film it",
          disposition: "supplied",
        },
      ],
      families: [
        { id: "tile-face", coverageArgument: { rule: "x", dischargingEvent: "y", citation: cite } },
      ],
    }),
  );
  w("docs/game-brief.md", "# Core loop\n- pieces circulate until matched [observed M-001]\n");

  const state = initState({ name: "R", mode: "reference", lane: "production" });
  state.engine = { engineGate: "resolved", engine: "web" };
  state.referenceIntake = { status: "validated" };
  state.templateScan = { status: "matched" };
  state.stage = "implementation";
  state.feature = { id: "F-1", title: "t", startedAt: "2020-01-01T00:00:00.000Z", status: "done" };

  // REAL, PASSING runtime records, fresh at the current source revision (web owes smoke/tests/capture
  // only — its adapter has no behavioural producer).
  const rev = sourceRevision({ root, engine: "web", gameDir: "Game" }).revision;
  mkdirSync(path.join(root, "shots"), { recursive: true });
  const cap = path.join(root, "shots", "cap.png");
  writeFileSync(cap, colourPng(1));
  const base = (extra) => ({
    featureId: "F-1",
    ranAt: "2020-06-01T00:00:00.000Z",
    provenance: { revision: rev },
    ...extra,
  });
  w(
    ".playdreams/var/state/feature-verify.json",
    JSON.stringify({
      smoke: base({ ok: true, progress: { found: true, screens: 1, stateDelta: true } }),
      tests: base({ ok: true, collected: { tests: 3, scripts: 1, failing: 0 } }),
      capture: base({ pngPath: cap }),
    }),
  );
  w(".playdreams/var/state/scope-state.json", JSON.stringify(state));

  // The gate RUNS (the nested package.json is found) and a fresh, verified feature ends cleanly.
  const pass = runVerifyGate({ cwd: root, env: {} });
  assert.equal(pass.block, false, "the nested-web gate must actually run and pass a fresh feature");

  // Edit a source file under Game/ — the recorded revision no longer matches; freshness rolls back.
  writeFileSync(
    path.join(root, "Game/src/main.ts"),
    "export const boot = () => { /* edited */ };\n",
  );
  const blocked = runVerifyGate({ cwd: root, env: {} });
  assert.equal(
    blocked.block,
    true,
    "a stale edit on a nested-web project must not end the turn green",
  );
  assert.match(blocked.payload.reason, /STALE — the capture depicts revision/);
  rmSync(root, { recursive: true, force: true });
});

test("unityProjectPresent detects ProjectSettings/ProjectVersion.txt or Assets/ under the game root", () => {
  const root = makeTempDir("pd-unity-");
  try {
    assert.equal(unityProjectPresent(root), false, "empty dir");
    mkdirSync(path.join(root, "ProjectSettings"), { recursive: true });
    writeFileSync(
      path.join(root, "ProjectSettings", "ProjectVersion.txt"),
      "m_EditorVersion: 6000",
    );
    assert.equal(unityProjectPresent(root), true);
    // honors config.gameDir (the engine project in a subdir)
    const sub = makeTempDir("pd-unity2-");
    mkdirSync(path.join(sub, ".playdreams"), { recursive: true });
    writeFileSync(
      path.join(sub, ".playdreams", "config.json"),
      JSON.stringify({ gameDir: "Game" }),
    );
    assert.equal(unityProjectPresent(sub), false, "no Unity project under Game/ yet");
    mkdirSync(path.join(sub, "Game", "Assets"), { recursive: true });
    assert.equal(unityProjectPresent(sub), true, "found under config.gameDir");
    rmSync(sub, { recursive: true, force: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── terra C2: the turn-end gate must BLOCK on a corrupt ledger, not skip it ───────────────────
test("a PRESENT-but-corrupt scope ledger blocks the turn-end gate as UNVERIFIABLE", () => {
  const root = makeTempDir("vfg-corrupt-");
  mkdirSync(path.join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(path.join(root, SCOPE_STATE), "{ mode: reference not json");
  const r = runVerifyGate({ cwd: root, env: {} });
  assert.equal(r.block, true, "a corrupt ledger read as null let the reference gate be skipped");
  assert.match(r.payload.reason, /UNVERIFIABLE.*present but unreadable/s);
  rmSync(root, { recursive: true, force: true });
});

// ── terra C1: the turn-end gate refuses an unresolved engine gate (no pre-seeded Godot) ──────────
test("reference project at stage done with an UNRESOLVED engine gate blocks as unverifiable", () => {
  const root = makeTempDir("vfg-gate-");
  mkdirSync(path.join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    path.join(root, ".playdreams/config.json"),
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );
  const s = initState({ name: "R", mode: "reference", lane: "production" }); // engineGate: "pending"
  s.stage = "done";
  writeFileSync(path.join(root, SCOPE_STATE), JSON.stringify(s));
  const r = runVerifyGate({ cwd: root, env: {} });
  assert.equal(r.block, true, "a reference project may not complete against the pre-seeded Godot");
  assert.match(r.payload.reason, /UNVERIFIABLE.*not "resolved"/s);
  rmSync(root, { recursive: true, force: true });
});

const NOWHERE =
  process.platform === "win32"
    ? "C:\\projects\\pd-nowhere-studio-7f3a\\.env.publisher"
    : "/srv/pd-nowhere-studio-7f3a/.env.publisher";

// A non-reference project at production / implementation / feature claimed done / engine godot.
function readyProject({ lane = "production" } = {}) {
  const cwd = makeTempDir("vfg-env-");
  mkdirSync(path.join(cwd, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(
    path.join(cwd, SCOPE_STATE),
    JSON.stringify({
      lane,
      stage: "implementation",
      engine: { engine: "godot" },
      feature: { id: "f1", status: "done" },
    }),
  );
  return cwd;
}

test("PATH-only Godot runs the gate and finds missing records", () => {
  const r = runVerifyGate({
    cwd: readyProject(),
    env: {},
    onPath: (c) => (c === "godot4" ? "/x/godot4" : null),
  });
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /verification is incomplete/);
});

test("no Godot warns and records the active feature as unverifiable through release", () => {
  const cwd = readyProject();
  writeVerifyRecord("featureChecks", { featureId: "f1", results: [] }, { root: cwd });
  const r = runVerifyGate({ cwd, env: {}, onPath: () => null });
  assert.equal(r.block, false);
  assert.equal(r.status, "unverifiable");
  assert.equal(r.skipReason, undefined);
  assert.match(
    r.warning,
    /feature checks are UNVERIFIABLE here: no Godot binary \(set GODOT_BIN\)/,
  );
  const saved = JSON.parse(readFileSync(path.join(cwd, FEATURE_VERIFY), "utf8"));
  assert.equal(saved.toolchain.status, "unverifiable");
  assert.equal(saved.toolchain.featureId, "f1");
  assert.deepEqual(saved.featureChecks.results, []);
  const policy = () => evaluateReleasePolicy({ root: cwd, track: "internal", stage: "export" });
  assert.match(policy().reason, /featureVerify.*unverifiable.*GODOT_BIN/i);
  assert.equal(runVerifyGate({ cwd, env: { GODOT_BIN: "godot" } }).block, true);
  assert.equal(policy().ok, false, "finding Godot alone does not verify missing records");
  writeFileSync(path.join(cwd, SCOPE_STATE), JSON.stringify({ feature: { id: "f2" } }));
  assert.equal(policy().ok, true, "a different feature does not inherit this warning");
});

test("stage done: no Godot warns and records unverifiable through release; a passing turn clears it", () => {
  const { root, gate } = proofProject({ stage: "done" });
  const toolchain = () =>
    JSON.parse(readFileSync(path.join(root, FEATURE_VERIFY), "utf8")).toolchain;
  const policy = () => evaluateReleasePolicy({ root, track: "internal", stage: "export" });
  assert.equal(toolchain(), undefined, "control: no mark yet");
  assert.equal(policy().ok, true, "control: release is open before the mark");
  const r = runVerifyGate({ cwd: root, env: {}, onPath: () => null });
  assert.equal(r.block, false);
  assert.equal(r.status, "unverifiable");
  assert.equal(r.skipReason, undefined);
  assert.match(
    r.warning,
    /feature checks are UNVERIFIABLE here: no Godot binary \(set GODOT_BIN\)/,
  );
  assert.equal(toolchain().status, "unverifiable");
  assert.equal(toolchain().featureId, "f1");
  assert.equal(policy().ok, false);
  assert.match(policy().reason, /featureVerify.*unverifiable.*GODOT_BIN/i);
  const later = gate(); // Godot present, the proof matches the code
  assert.deepEqual([later.block, later.warning], [false, undefined]);
  assert.equal(toolchain().status, "available");
  assert.equal(policy().ok, true);
});

test("no Godot: a finished project is told once per feature, the implementation stage every turn", () => {
  const turn = (cwd) => runVerifyGate({ cwd, env: {}, onPath: () => null });
  const cwd = readyProject();
  assert.match(turn(cwd).warning, /no Godot binary/);
  assert.match(turn(cwd).warning, /no Godot binary/, "implementation: every turn, as before");
  const finish = (id) =>
    writeFileSync(
      path.join(cwd, SCOPE_STATE),
      JSON.stringify({
        lane: "production",
        stage: "done",
        engine: { engine: "godot" },
        feature: { id, status: "done" },
      }),
    );
  finish("f2");
  assert.match(turn(cwd).warning, /no Godot binary/, "a new feature is told");
  const again = turn(cwd);
  assert.equal(again.block, false);
  assert.equal(again.status, "unverifiable");
  assert.equal(again.warning, undefined, "the same feature is not told twice");
  const saved = JSON.parse(readFileSync(path.join(cwd, FEATURE_VERIFY), "utf8"));
  assert.equal(saved.toolchain.status, "unverifiable", "the release check still sees it");
  finish("f3");
  assert.match(turn(cwd).warning, /no Godot binary/);
});

test("successful verification clears the toolchain warning", () => {
  const { root, gate } = artProject();
  const policy = () => evaluateReleasePolicy({ root, track: "internal", stage: "export" });
  runVerifyGate({ cwd: root, env: {}, onPath: () => null });
  assert.equal(policy().ok, false);
  assert.equal(gate().block, false);
  assert.equal(policy().ok, true);
});

test("GODOT_BIN only in .env counts as godotPresent (D3)", () => {
  const cwd = readyProject();
  writeFileSync(path.join(cwd, ".env"), "GODOT_BIN=/g/Godot_v4.6.2-stable.exe\n");
  const r = runVerifyGate({ cwd, env: {} });
  assert.notEqual(r.skipReason, "godot unavailable — cannot verify; skipping");
  assert.equal(r.block, true);
});

test("a missing publisher file blocks as UNVERIFIABLE naming the file by role — only when the gate would run", () => {
  const cwd = readyProject();
  writeFileSync(path.join(cwd, ".env"), `PUBLISHER_ENV_FILE=${NOWHERE}\n`);
  const r = runVerifyGate({ cwd, env: {} });
  assert.equal(r.block, true);
  // Keys plan G5: the reason names the file by role, never by path.
  assert.match(JSON.stringify(r.payload), /publisher file \(PUBLISHER_ENV_FILE\) does not exist/);
  assert.doesNotMatch(JSON.stringify(r.payload), /pd-nowhere-studio-7f3a/);
  const proto = readyProject({ lane: "prototype" }); // the gate does not run in the prototype lane
  writeFileSync(path.join(proto, ".env"), `PUBLISHER_ENV_FILE=${NOWHERE}\n`);
  assert.equal(runVerifyGate({ cwd: proto, env: {} }).block, false);
});

// ── B12 (I037): the UI-change art-verdict gate. A non-reference project whose smoke/tests/capture all
// pass; the only open question is whether Jen accepted a STARTED feature's UI change. ──
function artProject({ lane = "production", engine = "godot", baseline = true } = {}) {
  const root = makeTempDir("vfg-art-");
  const w = (rel, body) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  };
  w(".playdreams/config.json", JSON.stringify({ engine, gameDir: "." }));
  if (engine === "godot") w("project.godot", "[application]\n");
  if (engine === "unity") w("ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.0.1f1\n");
  if (engine === "web") w("package.json", JSON.stringify({ name: "g" }));
  w("scenes/ui/menu.tscn", "[gd_scene]\n");
  w("shots/cap.png", colourPng(1));
  const png = path.join(root, "shots", "cap.png");
  const base = { featureId: "f1" };
  writeVerifyRecord("smoke", { ok: true, ...base }, { root });
  writeVerifyRecord("tests", { ok: true, ...base }, { root });
  writeVerifyRecord("capture", stampFreshness({ pngPath: png }, { ...base, root, pngPath: png }), {
    root,
  });
  w(
    SCOPE_STATE,
    JSON.stringify({
      lane,
      stage: "implementation",
      engine: { engine },
      feature: { id: "f1", status: "done" },
    }),
  );
  if (baseline) stampUiBaseline(root, "f1");
  const gate = () => runVerifyGate({ cwd: root, env: { GODOT_BIN: "/g/godot" } });
  // These cases edit UI after the capture; its age is the proof cases' subject (proofProject).
  const saved = JSON.parse(readFileSync(path.join(root, FEATURE_VERIFY), "utf8"));
  delete saved.capture.provenance?.codeRevision;
  w(FEATURE_VERIFY, JSON.stringify(saved));
  return { root, png, w, gate };
}

test("art gate: a started feature that changed no UI passes; a changed UI scene with no record blocks", () => {
  const { w, gate } = artProject();
  assert.equal(gate().block, false, "UI unchanged since the feature's baseline");
  w("scenes/ui/menu.tscn", "[gd_scene load_steps=3]\n");
  const r = gate();
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /~scenes\/ui\/menu\.tscn; no art record/);
  assert.match(r.payload.reason, /jen-verdict\.mjs/, "the block names the recorder");
});

test("art gate: an accepted verdict on the current UI passes; a UI scene changed afterwards blocks", () => {
  const { root, png, w, gate } = artProject();
  w("scenes/ui/hud.tscn", "[gd_scene]\n");
  assert.equal(recordJenVerdict({ verdict: "accepted", png, root }).status, "pass");
  assert.equal(gate().block, false, "unchanged since the verdict");
  w("scenes/ui/menu.tscn", "[gd_scene load_steps=3]\n");
  const r = gate();
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /changed after her accepted verdict/);
});

test("art gate: a rejected verdict blocks; a verdict for another feature does not count", () => {
  const { root, png, w, gate } = artProject();
  w("scenes/ui/hud.tscn", "[gd_scene]\n");
  recordJenVerdict({ verdict: "rejected", png, root });
  assert.match(gate().payload.reason, /rejected verdict never satisfies/);
  recordJenVerdict({ verdict: "accepted", png, root, feature: "f0" });
  assert.match(gate().payload.reason, /art record is for feature f0/);
});

test("art gate: deleting the final UI file is a change (the baseline keeps the list)", () => {
  const { root, gate } = artProject();
  rmSync(path.join(root, "scenes"), { recursive: true });
  const r = gate();
  assert.equal(r.block, true);
  assert.match(r.payload.reason, /-scenes\/ui\/menu\.tscn/);
});

test("art gate: no baseline (a feature in flight before the gate) is grandfathered", () => {
  const { w, gate } = artProject({ baseline: false });
  w("scenes/ui/menu.tscn", "[gd_scene changed]\n");
  assert.equal(gate().block, false);
});

test("art gate: a baseline left by ANOTHER feature does not gate the active one", () => {
  const { root, w, gate } = artProject({ baseline: false });
  stampUiBaseline(root, "f0");
  w("scenes/ui/menu.tscn", "[gd_scene changed]\n");
  assert.equal(gate().block, false);
});

test("art gate: a history-less clone compares the baseline DIGEST, never git", () => {
  const { root, w, gate } = artProject();
  const p = path.join(root, ".playdreams/var/state/ui-baseline.json");
  const b = JSON.parse(readFileSync(p, "utf8"));
  writeFileSync(p, JSON.stringify({ ...b, gitRevision: "f".repeat(40) })); // a commit this box lacks
  assert.equal(gate().block, false);
  w("scenes/ui/menu.tscn", "[gd_scene changed]\n");
  assert.equal(gate().block, true);
});

test("art gate: a baseline under another policy owes a fresh verdict (clear re-stamp, not permanent)", () => {
  const { root, png, gate } = artProject();
  const p = path.join(root, ".playdreams/var/state/ui-baseline.json");
  writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), policy: "old-v0" }));
  assert.match(gate().payload.reason, /policy old-v0.*fresh verdict/);
  recordJenVerdict({ verdict: "accepted", png, root });
  assert.equal(gate().block, false, "one accepted verdict under the current policy clears it");
});

test("art gate: an art record taken under another policy must be re-recorded", () => {
  const { root, png, w, gate } = artProject();
  w("scenes/ui/hud.tscn", "[gd_scene]\n");
  recordJenVerdict({ verdict: "accepted", png, root });
  const p = path.join(root, ".playdreams/var/state/feature-verify.json");
  const fv = JSON.parse(readFileSync(p, "utf8"));
  writeFileSync(p, JSON.stringify({ ...fv, art: { ...fv.art, policy: "old-v0" } }));
  assert.match(gate().payload.reason, /art record was taken under policy old-v0.*re-record/);
});

test("art gate: a present-but-corrupt baseline blocks UNVERIFIABLE (never grandfathers)", () => {
  const { root, gate } = artProject();
  writeFileSync(path.join(root, ".playdreams/var/state/ui-baseline.json"), "{not json");
  assert.match(gate().payload.reason, /UNVERIFIABLE/);
});

test("art gate: the prototype lane skips; the web engine is exempt (style-card offered, never gated)", () => {
  const proto = artProject({ lane: "prototype" });
  proto.w("scenes/ui/menu.tscn", "[gd_scene changed]\n");
  assert.match(proto.gate().skipReason, /prototype/);
  const web = artProject({ engine: "web" });
  web.w("scenes/ui/menu.tscn", "[gd_scene changed]\n");
  assert.equal(web.gate().block, false);
});

test("art gate: Unity behaves like Godot", () => {
  const { root, png, w, gate } = artProject({ engine: "unity" });
  assert.equal(gate().block, false);
  w("scenes/ui/menu.tscn", "[gd_scene changed]\n");
  assert.equal(gate().block, true);
  assert.equal(recordJenVerdict({ verdict: "accepted", png, root }).status, "pass");
  assert.equal(gate().block, false);
});

test("Unity: the art gate's warning and the test-first notice are both shown", () => {
  const { root, gate } = artProject({ engine: "unity" }); // no git: the baseline carries a warning
  assert.doesNotMatch(gate().warning, /test-first/, "control: not enrolled");
  recordImplDispatch(root, "f1");
  const v = gate();
  assert.equal(v.block, false);
  assert.match(v.warning, /uncommitted-UI check was unverifiable/);
  assert.match(v.warning, /test-first: not verified, no Unity runner/);
});

// ── "Done" must match the current code: proof carries a code-only fingerprint, and one code version
// stops a turn at most once. ──
function proofProject({ stage = "implementation", ...o } = {}) {
  const p = artProject({ baseline: false, ...o });
  p.w("main.gd", "extends Node\n");
  const scope = (patch) => {
    const s = JSON.parse(readFileSync(path.join(p.root, SCOPE_STATE), "utf8"));
    p.w(SCOPE_STATE, JSON.stringify({ ...s, ...patch }));
  };
  scope({ stage });
  // The three records as the runners stamp them, on the code as it is now.
  const prove = (patch = {}) => {
    const stamp = (r, extra) => stampFreshness(r, { featureId: "f1", root: p.root, ...extra });
    const smoke = stamp({ ok: true });
    const capture = stamp({ pngPath: p.png }, { pngPath: p.png });
    p.w(FEATURE_VERIFY, JSON.stringify({ smoke, tests: smoke, capture, ...patch }));
  };
  prove();
  return { ...p, scope, prove };
}

test("proof: an edit after the proof blocks once per code version, in every stage", () => {
  for (const stage of ["intake", "implementation", "done"]) {
    const { w, gate, prove } = proofProject({ stage });
    assert.deepEqual([gate().block, gate().warning], [false, undefined], `${stage}: fresh`);
    w("main.gd", "extends Node2D\n");
    const v = gate();
    assert.equal(v.block, true, stage);
    assert.match(v.payload.reason, /proof is outdated: smoke, tests, capture of feature f1/);
    assert.match(v.payload.reason, /run-smoke\.mjs.*run-capture\.mjs/);
    assert.match(v.payload.reason, /or end the turn again to accept it as it is/);
    const again = gate();
    assert.equal(again.block, false, `${stage}: the same code never blocks twice`);
    assert.match(again.warning, /^proof: NOT verified on the current code: [^\n]*$/);
    w("main.gd", "extends Node\n");
    assert.deepEqual([gate().block, gate().warning], [false, undefined], `${stage}: restored`);
    w("main.gd", "extends Node3D\n");
    prove();
    assert.deepEqual([gate().block, gate().warning], [false, undefined], `${stage}: proven again`);
    w("main.gd", "extends Node2D\n");
    assert.equal(gate().block, false, `${stage}: a version already reported stays reported`);
  }
});

test("proof: docs, Markdown and import sidecars are not code", () => {
  const { w, gate } = proofProject();
  for (const f of ["docs/GDD.md", "README.md", "art/a.png.import"]) w(f, "changed\n");
  assert.deepEqual([gate().block, gate().warning], [false, undefined]);
});

test("proof: an edit that keeps size and modified time is still detected", () => {
  const { root, w, gate, prove } = proofProject();
  const f = path.join(root, "main.gd");
  const old = new Date(Date.now() - 60_000);
  utimesSync(f, old, old);
  prove();
  assert.equal(gate().block, false);
  const { mtime } = statSync(f);
  w("main.gd", "extends Nope\n");
  utimesSync(f, mtime, mtime);
  assert.equal(gate().block, true);
});

test("proof: records without a code version give a notice, never a block", () => {
  for (const stage of ["implementation", "done"]) {
    const { w, gate, prove } = proofProject({ stage });
    const bare = { ok: true, featureId: "f1" };
    w("main.gd", "extends Node2D\n");
    prove({ smoke: bare, tests: bare });
    const v = gate();
    assert.equal(v.block, false);
    assert.match(v.warning, /not verified against the current code: smoke, tests of feature f1/);
  }
});

test("proof: a missing or failed record blocks every implementation turn, and once per code version elsewhere", () => {
  for (const patch of [{ smoke: null }, { tests: { ok: false, featureId: "f1" } }]) {
    const { w, gate, scope, prove } = proofProject();
    prove(patch);
    for (let i = 0; i < 3; i++) {
      const v = gate();
      assert.equal(v.block, true, "implementation: every turn");
      assert.match(v.payload.reason, /verification is incomplete.*end the turn again/s);
    }
    scope({ stage: "done" });
    const v = gate();
    assert.equal(v.block, true);
    assert.match(v.payload.reason, /or end the turn again to accept it as it is/);
    const again = gate();
    assert.equal(again.block, false);
    assert.match(again.warning, /^NOT verified: [^\n]*missing or failed[^\n]*$/);
    w("main.gd", "extends Node2D\n");
    assert.equal(gate().block, true, "new code: once more");
    assert.equal(gate().block, false);
  }
});

test("proof: a reported stale version never hides the art gate in the implementation stage", () => {
  const { w, gate, scope } = proofProject();
  scope({ artGate: { since: "2026-10-17T00:00:00.000Z" } });
  w("main.gd", "extends Node2D\n");
  assert.match(gate().payload.reason, /proof is outdated/);
  for (let i = 0; i < 2; i++) assert.match(gate().payload.reason, /no matching UI baseline/);
  scope({ stage: "done" });
  assert.equal(
    gate().block,
    false,
    "outside implementation this code version was already reported",
  );
});

test("proof: Unity names its own runners; prototype and web projects are unchanged", () => {
  const unity = proofProject({ engine: "unity" });
  unity.w("Assets/A.cs", "class A {}\n");
  assert.match(unity.gate().payload.reason, /tests-run.*unity-verify-record\.mjs/);
  const proto = proofProject({ lane: "prototype" });
  proto.w("main.gd", "extends Node2D\n");
  assert.match(proto.gate().skipReason, /prototype/);
  const web = proofProject({ engine: "web" });
  web.w("src/main.ts", "export {};\n");
  assert.deepEqual([web.gate().block, web.gate().warning], [false, undefined]);
  web.prove({ smoke: null });
  for (let i = 0; i < 2; i++) assert.doesNotMatch(web.gate().payload.reason, /end the turn again/);
  web.scope({ stage: "done" });
  assert.match(web.gate().skipReason, /implementation-only/);
});

test("proof: a missing publisher file outside the implementation stage stops one turn, not every turn", () => {
  const { root, w } = proofProject({ stage: "done" });
  w(".env", `PUBLISHER_ENV_FILE=${NOWHERE}\n`);
  assert.equal(runVerifyGate({ cwd: root, env: {} }).block, true);
  assert.match(runVerifyGate({ cwd: root, env: {} }).warning, /^NOT verified: .*UNVERIFIABLE/);
});

// ── terra wave6b #4: after rollout (artGate.since) a missing/mismatched baseline is not grandfathered ──
test("art gate: after artGate.since, a current feature with no matching baseline is UNVERIFIABLE", () => {
  const { root, gate } = artProject({ baseline: false });
  const p = path.join(root, SCOPE_STATE);
  const s = JSON.parse(readFileSync(p, "utf8"));
  writeFileSync(p, JSON.stringify({ ...s, artGate: { since: "2026-10-17T00:00:00.000Z" } }));
  const r = gate();
  assert.equal(r.block, true);
  assert.match(
    r.payload.reason,
    /UNVERIFIABLE.*after the art gate's rollout.*no matching UI baseline \(none\)/s,
  );
  stampUiBaseline(root, "f0"); // a baseline for ANOTHER feature does not satisfy it either
  assert.match(gate().payload.reason, /baseline is for f0/);
});

// ── terra wave6b #5: the cache never decides a PASS ──
test("art gate: a same-size, same-mtime UI edit behind a primed cache still BLOCKS (exact re-hash on pass)", () => {
  const { root, gate } = artProject({ baseline: false });
  const f = path.join(root, "scenes/ui/menu.tscn");
  const old = new Date(Date.now() - 60_000);
  utimesSync(f, old, old);
  stampUiBaseline(root, "f1");
  uiSnapshot(root); // prime the cache with the baseline bytes (entry trusted: mtime is 60s old)
  const { mtime } = statSync(f);
  writeFileSync(f, "[gd_scenX]\n"); // same size
  utimesSync(f, mtime, mtime); // and the same mtime the cache holds
  assert.equal(uiSnapshot(root).uiDigest, readUiBaselineDigest(root), "the cache alone is fooled");
  const r = gate();
  assert.equal(r.block, true, "the pass path re-hashed and saw the edit");
  assert.match(r.payload.reason, /~scenes\/ui\/menu\.tscn/);
});
const readUiBaselineDigest = (root) =>
  JSON.parse(readFileSync(path.join(root, ".playdreams/var/state/ui-baseline.json"), "utf8"))
    .uiDigest;

// ── terra wave6c #2: every final decision is exact, and the cache heals from it ──
test("art gate: an mtime-preserved edit then an mtime-preserved REVERT passes, and the cache heals", () => {
  const { root, gate } = artProject({ baseline: false });
  const f = path.join(root, "scenes/ui/menu.tscn");
  const old = new Date(Date.now() - 60_000);
  utimesSync(f, old, old);
  stampUiBaseline(root, "f1");
  uiSnapshot(root);
  const { mtime } = statSync(f);
  writeFileSync(f, "[gd_scenX]\n");
  utimesSync(f, mtime, mtime);
  assert.equal(gate().block, true, "the edit is seen");
  writeFileSync(f, "[gd_scene]\n"); // revert the bytes, keep the mtime
  utimesSync(f, mtime, mtime);
  assert.equal(gate().block, false, "the revert passes — no permanent false block");
  const cache = JSON.parse(
    readFileSync(path.join(root, ".playdreams/var/state/ui-hash-cache.json"), "utf8"),
  );
  const base = JSON.parse(
    readFileSync(path.join(root, ".playdreams/var/state/ui-baseline.json"), "utf8"),
  );
  assert.equal(
    cache.entries["scenes/ui/menu.tscn"].hash,
    base.files["scenes/ui/menu.tscn"],
    "healed",
  );
});

// ── terra wave6c #3: a dirty start is a WARNING on the pass or block message, never a block ──
test("art gate: a baseline taken over uncommitted UI warns on pass and on block; no-git warns too", () => {
  const { root, w, gate } = artProject({ baseline: false });
  stampUiBaseline(root, "f1", {
    uncommitted: { status: "dirty", files: ["scenes/ui/menu.tscn"] },
  });
  const pass = gate();
  assert.equal(pass.block, false);
  assert.match(pass.warning, /baseline taken over uncommitted UI changes: scenes\/ui\/menu\.tscn/);
  w("scenes/ui/menu.tscn", "[gd_scene changed]\n");
  assert.match(gate().payload.reason, /WARNING: baseline taken over uncommitted UI changes/);
  const nogit = artProject({ baseline: false });
  stampUiBaseline(nogit.root, "f1", { uncommitted: { status: "unverifiable", reason: "no git" } });
  assert.match(nogit.gate().warning, /uncommitted-UI check was unverifiable/);
});
