// reference-route-contract — the Arc-1 END-TO-END PROOF. One temp Godot-shaped project whose scope
// ledger is written by the route's REAL init call (spawnSync of scope-state.mjs's initState+saveState,
// exactly as start-from-reference.md step 2 spells it — never a hand-built ledger), driven through the
// whole fail-closed pipeline: the production gate refuses each write until its stage is met, the ordered
// stage walk names the first unmet stage, plan-lint blocks on the same design verdict, the turn-end gate
// binds runtime evidence to the source revision, and the Godot negatives that must NEVER gate stay open.
// Every consequence here is code from Tasks 1.1–1.12; this test is the doctrine sentence, executable.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decide } from "../hooks/reference-production-gate.mjs";
import { runVerifyGate } from "../hooks/verify-feature-gate.mjs";
import { designProvenanceVerdict } from "./design-provenance.mjs";
import { colourPng, fixtureProject } from "./lib/reference-stage-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { planLintVerdict } from "./plan-lint.mjs";
import { auditProject } from "./player-driven.mjs";
import { absenceVerdict } from "./reference-absence.mjs";
import { COMPLETION_CHECKS } from "./reference-completion-checks.mjs";
import { adapterFor } from "./reference-engine-adapter.mjs";
import { completionVerdict } from "./reference-route.mjs";
import { requireStage, STAGES, stageStatus } from "./reference-stage-order.mjs";
import { loadStateStrict, saveState } from "./scope-state.mjs";
import { isReferenceProject } from "./scope-state-reference.mjs";
import { sourceRevision } from "./source-fingerprint.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const SCOPE = ".playdreams/var/state/scope-state.json";
const MEASUREMENTS = ".playdreams/var/reference/measurements.json";
const ABSENCE = ".playdreams/var/reference/absence-list.json";
const cite = { clip: "clip1", frame: 2661, extraction: "clip1-native-30fps", fps: 30 };
const LEDGER = {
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
};
const ABSENCE_BASE = {
  schemaVersion: 1,
  dimension: "2d",
  sweepFps: 30,
  extraction: "clip1-native-30fps",
  screens: [{ id: "gameplay", citation: cite }],
  families: [
    { id: "tile-face", coverageArgument: { rule: "x", dischargingEvent: "y", citation: cite } },
  ],
};
const gap = (disposition) => ({
  id: "tray-capacity",
  question: "how many slots?",
  limitKind: "coverage",
  remedy: "film it",
  disposition,
});
const ABSENCE_COMPLETE = { ...ABSENCE_BASE, gaps: [gap("supplied")] };
const ABSENCE_OPEN = { ...ABSENCE_BASE, gaps: [gap("open")] };

// THE ROUTE'S REAL INIT (start-from-reference.md step 2), run in its own node process with cwd = the
// temp project, so saveState writes the ledger to the temp tree exactly as the command does.
function realInit(root) {
  const url = pathToFileURL(join(SCRIPTS, "scope-state.mjs")).href;
  const code = `import(${JSON.stringify(url)}).then(m=>m.saveState(m.initState({name:'R',mode:'reference',lane:'production'})))`;
  const r = spawnSync(process.execPath, ["-e", code], {
    windowsHide: true,
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `real init failed: ${r.stderr}`);
}

// Build a temp Godot project, write its ledger with the REAL init, then stamp the gates a real project
// stamps by hand (engine resolved, intake validated, template scan recorded). `absence` seeds the list.
function refProject({ absence = ABSENCE_COMPLETE } = {}) {
  const root = makeTempDir("rrc-");
  mkdirSync(join(root, "Game"), { recursive: true });
  writeFileSync(
    join(root, "Game/project.godot"),
    '[application]\nrun/main_scene="res://main.tscn"\n',
  );
  writeFileSync(join(root, "Game/main.gd"), "extends Node2D\n");
  mkdirSync(join(root, ".playdreams/var/reference"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );
  realInit(root);
  const s = loadStateStrict(join(root, SCOPE));
  s.engine = { engineGate: "resolved", engine: "godot" };
  s.referenceIntake = { status: "validated" };
  s.templateScan = { status: "matched" };
  saveState(s, join(root, SCOPE));
  writeFileSync(join(root, MEASUREMENTS), JSON.stringify(LEDGER));
  writeFileSync(join(root, ABSENCE), JSON.stringify(absence));
  return root;
}

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);
// The production gate, pointed at the temp project through injection (its own resolution is cwd-bound);
// the injected verdicts are the REAL ones over the temp tree, not stubs.
const gate = (root, file) =>
  decide(
    { tool_input: { file_path: file } },
    () => loadStateStrict(join(root, SCOPE)),
    () => readJson(join(root, ABSENCE)),
    () => "godot",
    { absence: absenceVerdict, design: (s) => designProvenanceVerdict({ root, state: s }) },
  );
const ctxOf = (root) => ({
  root,
  state: loadStateStrict(join(root, SCOPE)),
  engine: "godot",
  gameDir: "Game",
  adapter: adapterFor("godot"),
});
const setAbsence = (root, a) => writeFileSync(join(root, ABSENCE), JSON.stringify(a));
const setBrief = (root, bullet) => {
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "docs/game-brief.md"), `# Core loop\n- pieces circulate ${bullet}\n`);
};

// ── Group 1: isReferenceProject on the ledger the real init writes, stable across a re-run ──────────
test("the real init writes a reference ledger, and a second run (route re-run) keeps it one", () => {
  const root = makeTempDir("rrc-init-");
  realInit(root);
  assert.equal(isReferenceProject(loadStateStrict(join(root, SCOPE))), true);
  realInit(root);
  assert.equal(isReferenceProject(loadStateStrict(join(root, SCOPE))), true);
  rmSync(root, { recursive: true, force: true });
});

// ── Groups 2 + 3 + 3b(stageStatus) + 4: the ordered sequence, refused stage by stage ────────────────
test("the production gate refuses each write until its stage is met, naming the unmet stage", () => {
  // 2: before intake is validated, the brief is blocked naming `intake`.
  const root = refProject();
  const s = loadStateStrict(join(root, SCOPE));
  s.referenceIntake = { status: "in-progress" };
  saveState(s, join(root, SCOPE));
  let d = gate(root, "docs/game-brief.md");
  assert.equal(d.block, true);
  assert.match(d.reason, /unmet stage intake/);

  // validated but the absence list is incomplete -> the brief is blocked naming `evidence`.
  const s2 = loadStateStrict(join(root, SCOPE));
  s2.referenceIntake = { status: "validated" };
  saveState(s2, join(root, SCOPE));
  setAbsence(root, ABSENCE_OPEN);
  d = gate(root, "docs/game-brief.md");
  assert.equal(d.block, true);
  assert.match(d.reason, /unmet stage evidence/);

  // absence complete, no docs yet: the FIRST brief is allowed (design-document class) while game code
  // is blocked naming `design` — there is no design document to implement against.
  setAbsence(root, ABSENCE_COMPLETE);
  assert.equal(gate(root, "docs/game-brief.md").block, false);
  d = gate(root, "Game/main.gd");
  assert.equal(d.block, true);
  assert.match(d.reason, /unmet stage design/);

  // 3: an untagged mechanics bullet — the brief edit is a repair (allowed); code AND art block naming
  // the brief; the stage walk agrees (intake+evidence satisfied, design first unmet).
  mkdirSync(join(root, "docs"), { recursive: true });
  setBrief(root, "until matched");
  assert.equal(gate(root, "docs/game-brief.md").block, false, "the brief stays writable (repair)");
  for (const f of ["Game/main.gd", "Game/art/x.png"]) {
    const b = gate(root, f);
    assert.equal(b.block, true, f);
    assert.match(b.reason, /unmet stage design/);
    assert.match(b.reason, /game-brief\.md/);
  }
  const walk = stageStatus(ctxOf(root));
  assert.deepEqual(walk.satisfied, ["intake", "evidence"]);
  assert.equal(walk.unmet[0].stage, "design");
  assert.equal(requireStage("implementation", ctxOf(root)).stage, "design", "first unmet is named");

  // 4: plan-lint over the real design verdict blocks while the brief is untagged.
  const badDesign = designProvenanceVerdict({ root, state: loadStateStrict(join(root, SCOPE)) });
  assert.equal(badDesign.status, "fail");
  const pl = planLintVerdict("## Tasks\n- build the board\n", {
    referenceProject: true,
    designVerdict: badDesign,
  });
  assert.equal(pl.ok, false, "a plan built on an untagged brief does not pass plan-lint");
  assert.ok(pl.violations.some((v) => v.rule === "untagged-design-claim"));

  // [user-specified] backs the claim -> code allowed. [observed M-999] is a ghost id -> blocked again.
  setBrief(root, "until matched [user-specified]");
  assert.equal(gate(root, "Game/main.gd").block, false, "a tagged claim admits code");
  setBrief(root, "until matched [observed M-999]");
  assert.equal(gate(root, "Game/main.gd").block, true, "an id the ledger lacks blocks again");

  // Deleting the measurement ledger blocks code naming exactly that; the brief stays writable throughout.
  rmSync(join(root, MEASUREMENTS), { force: true });
  const noLedger = gate(root, "Game/main.gd");
  assert.equal(noLedger.block, true);
  assert.match(noLedger.reason, /no measurement ledger/);
  assert.equal(gate(root, "docs/game-brief.md").block, false, "the brief is never gated by design");
  rmSync(root, { recursive: true, force: true });
});

// ── Group 3b (terminal): no play-witness.json -> done-unvalidated; a passing controls witness -> done ─
test("the route terminal is done only with a passing controls witness (D10)", () => {
  const result = (controlsPass) => {
    const checks = COMPLETION_CHECKS.filter(
      (id) => !["perAssetAudits", "smoothnessAudits", "controlsWitness"].includes(id),
    ).map((id) => ({ id, status: "PASS", exit: 0 }));
    checks.push(
      { id: "perAssetAudit:t", status: "PASS" },
      { id: "smoothnessAudit:t", status: "PASS" },
    );
    if (controlsPass) checks.push({ id: "controlsWitness", status: "PASS" });
    return {
      ok: true,
      calibration: { status: "validated", dimension: "2d" },
      mayClaimVerified: controlsPass,
      unverified: controlsPass
        ? []
        : [
            {
              id: "controlsWitness",
              class: "cannot-judge",
              reason: "no play-witness.json",
              needs: "declare one",
            },
          ],
      checks,
      problems: [],
      fingerprint: { fingerprint: "fp1" },
    };
  };
  assert.equal(
    completionVerdict(result(false), { fingerprint: "fp1" }).terminal,
    "done-unvalidated",
  );
  assert.equal(completionVerdict(result(true), { fingerprint: "fp1" }).terminal, "done");
});

// ── Group 3b (stage walk): every stage, on real projects advanced to it, names its first unmet one ──
test("the ordered stage walk grows its satisfied prefix stage by stage", () => {
  let prev = -1;
  for (const target of [
    "intake",
    "evidence",
    "design",
    "implementation",
    "feature-complete",
    "route-complete",
  ]) {
    const ctx = fixtureProject(target);
    const st = stageStatus(ctx);
    const idx = STAGES.indexOf(target);
    assert.ok(st.satisfied.length > prev, `${target}: the satisfied prefix must grow`);
    for (const s of STAGES.slice(0, idx + 1))
      assert.ok(st.satisfied.includes(s), `${target}: ${s} must be satisfied`);
    prev = st.satisfied.length;
    // The next stage after a fully-satisfied one is the first unmet the walk names.
    if (idx + 1 < STAGES.length) {
      const u = requireStage(STAGES[idx + 1], ctx);
      assert.equal(u?.stage, STAGES[idx + 1], `${target}: the next stage is refused by name`);
    }
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

// ── Group 5: the turn-end gate is fail-closed on a missing result and an unresolvable engine ────────
test("runVerifyGate blocks 'no route result' at stage done, and UNVERIFIABLE with the config gone", () => {
  const root = refProject();
  const s = loadStateStrict(join(root, SCOPE));
  s.stage = "done";
  saveState(s, join(root, SCOPE));
  const noResult = runVerifyGate({ cwd: root, env: { GODOT_BIN: "godot" } });
  assert.equal(noResult.block, true);
  assert.match(noResult.payload.reason, /no route result/);

  // Config deleted: the engine cannot be resolved, so BOTH the completion path and the per-feature path
  // block as UNVERIFIABLE naming /select-engine — never the pre-seeded Godot default.
  rmSync(join(root, ".playdreams/config.json"), { force: true });
  assert.match(
    runVerifyGate({ cwd: root, env: { GODOT_BIN: "godot" } }).payload.reason,
    /UNVERIFIABLE.*select-engine/s,
  );
  const s2 = loadStateStrict(join(root, SCOPE));
  s2.stage = "implementation";
  s2.feature = { id: "F-1", title: "t", status: "done", fixAttempts: 0, fixBudget: 3 };
  saveState(s2, join(root, SCOPE));
  assert.match(
    runVerifyGate({ cwd: root, env: { GODOT_BIN: "godot" } }).payload.reason,
    /UNVERIFIABLE.*select-engine/s,
  );
  rmSync(root, { recursive: true, force: true });
});

// ── Group 6: runtime evidence is bound to the source revision — a later code edit blocks STALE ──────
test("valid+fresh records pass the turn-end; a Game code edit afterwards blocks STALE", () => {
  const ctx = fixtureProject("feature-complete");
  const env = { GODOT_BIN: "godot" };
  assert.equal(
    runVerifyGate({ cwd: ctx.root, env }).block,
    false,
    "fresh evidence ends the turn clean",
  );
  writeFileSync(join(ctx.root, "Game/main.gd"), "extends Node2D # edited after the evidence\n");
  const blocked = runVerifyGate({ cwd: ctx.root, env });
  assert.equal(blocked.block, true);
  assert.match(blocked.payload.reason, /STALE/);
  rmSync(ctx.root, { recursive: true, force: true });
});

// ── Group 7: the Godot negatives that must never gate, and the source-revision skip set ─────────────
const DEFECTIVE_AUTOLOAD = `extends Node
func _ready() -> void:
	set_process(true)
	var driver: Object = load("res://pipeline/driver.gd").new()
	add_child(driver)
	driver.run_scenario("valid_match")
`;
test("Godot negatives: tests and the absence list are never gated; captures/.godot never move the revision", () => {
  const root = refProject();
  setBrief(root, "until matched [observed M-001]"); // a clean, backed brief so nothing else blocks
  // A .gd under tests/ and a write to the absence list are never production-gated.
  assert.equal(gate(root, "Game/tests/test_board.gd").block, false, "tests are never gated");
  assert.equal(gate(root, ABSENCE).block, false, "the absence list must stay writable");

  // Captures and the engine cache never move the source revision; a real source edit does.
  const rev0 = sourceRevision({ root, engine: "godot", gameDir: "Game" }).revision;
  mkdirSync(join(root, "Game/screenshots"), { recursive: true });
  writeFileSync(join(root, "Game/screenshots/x.png"), colourPng(3));
  mkdirSync(join(root, "Game/.godot"), { recursive: true });
  writeFileSync(join(root, "Game/.godot/cache"), "cache");
  assert.equal(
    sourceRevision({ root, engine: "godot", gameDir: "Game" }).revision,
    rev0,
    "captures and .godot are outside the source revision",
  );
  writeFileSync(join(root, "Game/main.gd"), "extends Node2D # a real source edit\n");
  assert.notEqual(
    sourceRevision({ root, engine: "godot", gameDir: "Game" }).revision,
    rev0,
    "a game-code edit moves the revision",
  );
  rmSync(root, { recursive: true, force: true });

  // The player-driven audit still fails a self-playing autoload (the defect this lane exists for).
  const bad = auditProject({
    projectGodot: '[autoload]\nProbe="*res://probe.gd"\n',
    readScript: () => DEFECTIVE_AUTOLOAD,
  });
  assert.equal(bad.ok, false, "an autoload that plays the game for you is never all-clear");
});
