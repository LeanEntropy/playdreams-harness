import assert from "node:assert/strict";
import { test } from "node:test";
import {
  baseDeviceFor,
  baseDeviceNeeded,
  emitGateAgent,
  GateError,
  gateAgentEvent,
  initState,
  nextAction,
  resolveEngineGate,
  setBaseDevice,
  setFeatureStatus,
  setFixBudget,
  setStage,
  setTargets,
  stampGate,
  stampVfxPlanProposed,
  statusReport,
  summarizeState,
  vfxPlanProposed,
} from "./scope-state.mjs";

// --- C0: per-project target platforms (web/android/ios), no default assumed ---

test("setTargets round-trips a validated platform list", () => {
  let s = initState({}, () => "t");
  s = setTargets(s, ["web", "android"], () => "t");
  assert.deepEqual(s.targets, ["web", "android"]);
});

test("an unset targets is distinguishable from an empty [] (so the harness can ASK)", () => {
  const s = initState({}, () => "t");
  assert.equal("targets" in s, false, "initState does not assume a target");
  const cleared = setTargets(s, [], () => "t");
  assert.deepEqual(cleared.targets, [], "explicit empty is recorded, distinct from unset");
});

test("setTargets rejects unknown platforms and de-dupes", () => {
  const s = initState({}, () => "t");
  assert.throws(() => setTargets(s, ["web", "switch"], () => "t"), GateError);
  assert.deepEqual(setTargets(s, ["web", "web", "ios"], () => "t").targets, ["web", "ios"]);
  assert.deepEqual(setTargets(s, ["windows"], () => "t").targets, ["windows"]);
});

test("statusReport surfaces declared targets (or 'unset — ask')", () => {
  let s = initState({ name: "G" }, () => "t");
  assert.match(statusReport(s), /targets: unset/i);
  s = setTargets(s, ["web", "ios"], () => "t");
  assert.match(statusReport(s), /targets: web, ios/);
});

// --- the base target device (asked at intake beside `targets`) ---
// The point of every case here is the ASK and the MATCH KEY: which projects owe an answer, and that
// the answer carries the identifier a device-farm claim is later compared against.

test("setBaseDevice round-trips per platform, with the farm-matchable model and the human label", () => {
  let s = setTargets(
    initState({}, () => "t"),
    ["android", "ios"],
    () => "t",
  );
  s = setBaseDevice(s, "android", { model: "redfin", label: "Pixel 5" }, () => "T1");
  s = setBaseDevice(s, "ios", { model: "iPhone14,5", label: "iPhone 13" }, () => "T2");
  assert.deepEqual(s.baseDevice.android, {
    model: "redfin",
    label: "Pixel 5",
    declaredAt: "T1",
  });
  assert.equal(s.baseDevice.ios.model, "iPhone14,5");
  assert.equal(baseDeviceFor(s, "android").label, "Pixel 5");
  assert.equal(baseDeviceFor(s, "web"), null);
});

test("a WEB-ONLY project is never asked for a base device", () => {
  const s = setTargets(
    initState({}, () => "t"),
    ["web"],
    () => "t",
  );
  assert.deepEqual(baseDeviceNeeded(s), [], "web declares no device hardware to target");
  assert.throws(
    () => setBaseDevice(s, "android", { model: "redfin", label: "Pixel 5" }, () => "t"),
    GateError,
    "declaring a device for an untargeted platform is a mis-answered intake question",
  );
});

test("the ask is decided in code: only declared mobile platforms owe an answer, once", () => {
  let s = setTargets(
    initState({}, () => "t"),
    ["web", "android"],
    () => "t",
  );
  assert.deepEqual(baseDeviceNeeded(s), ["android"]);
  s = setBaseDevice(s, "android", { model: "redfin", label: "Pixel 5" }, () => "t");
  assert.deepEqual(baseDeviceNeeded(s), [], "answered — the intake question does not repeat");
  const both = setTargets(
    initState({}, () => "t"),
    ["android", "ios"],
    () => "t",
  );
  assert.deepEqual(baseDeviceNeeded(both), ["android", "ios"]);
});

test("targets never asked (older projects) asks nothing — the harness invents no platform", () => {
  const s = initState({}, () => "t");
  assert.equal("targets" in s, false);
  assert.deepEqual(baseDeviceNeeded(s), []);
  assert.equal(baseDeviceFor(s, "android"), null, "absent baseDevice reads as not-declared");
  assert.deepEqual(
    baseDeviceNeeded({ schemaVersion: 1 }),
    [],
    "a bare legacy state is safe to read",
  );
});

test("setBaseDevice refuses an unusable declaration rather than recording a blank one", () => {
  const s = setTargets(
    initState({}, () => "t"),
    ["android"],
    () => "t",
  );
  assert.throws(() => setBaseDevice(s, "switch", { model: "m", label: "l" }, () => "t"), GateError);
  // No model = nothing for a farm matrix to be matched against; no label = nothing an operator reads.
  assert.throws(() => setBaseDevice(s, "android", { label: "Pixel 5" }, () => "t"), GateError);
  assert.throws(
    () => setBaseDevice(s, "android", { model: "  ", label: "Pixel 5" }, () => "t"),
    GateError,
  );
  assert.throws(() => setBaseDevice(s, "android", { model: "redfin" }, () => "t"), GateError);
});

// --- VFX/juice plan one-shot (mirrors uiTemplates) ---

test("vfxPlanProposed: absent field reads as not-proposed (older states)", () => {
  assert.equal(vfxPlanProposed({ schemaVersion: 1 }), false);
  assert.equal(vfxPlanProposed(initState({}, () => "t")), false);
});

test("stampVfxPlanProposed flips the one-shot and records the registry page", () => {
  let s = initState({}, () => "t");
  s = stampVfxPlanProposed(s, { registryPage: "art-vfx-plan" }, () => "2026-07-01T00:00:00.000Z");
  assert.equal(vfxPlanProposed(s), true);
  assert.equal(s.vfxPlan.proposedAt, "2026-07-01T00:00:00.000Z");
  assert.equal(s.vfxPlan.registryPage, "art-vfx-plan");
  assert.match(summarizeState(s), /vfx=proposed/);
  assert.match(statusReport(s), /vfx plan: proposed \(art-vfx-plan\)/);
});

test("initState yields stage=intake, all gates pending, engineGate pending", () => {
  const s = initState({ name: "Frog Jump", mode: "scratch" }, () => "2026-06-01T00:00:00.000Z");
  assert.equal(s.stage, "intake");
  assert.equal(s.gates.A_artDirection.status, "pending");
  assert.equal(s.engine.engineGate, "pending");
  assert.equal(s.project.name, "Frog Jump");
});

test("stampGate B before A throws GateError", () => {
  const s = initState({}, () => "t");
  assert.throws(() => stampGate(s, "B_gdd", () => "t"), GateError);
});

test("happy path A -> B -> engineGate -> C", () => {
  const now = () => "2026-06-01T00:00:00.000Z";
  let s = initState({}, now);
  s = stampGate(s, "A_artDirection", now);
  assert.equal(s.gates.A_artDirection.status, "approved");
  assert.ok(s.gates.A_artDirection.approvedAt);
  s = stampGate(s, "B_gdd", now);
  s = resolveEngineGate(s, "godot", "4.6", now);
  assert.equal(s.engine.engineGate, "resolved");
  s = stampGate(s, "C_readiness", now);
  assert.equal(s.gates.C_readiness.status, "approved");
});

test("resolveEngineGate before B throws", () => {
  const s = initState({}, () => "t");
  assert.throws(() => resolveEngineGate(s, "godot", "4.6", () => "t"), GateError);
});

test("setStage to implementation before C throws", () => {
  const s = initState({}, () => "t");
  assert.throws(() => setStage(s, "implementation"), GateError);
});

test("setStage rejects an unknown stage", () => {
  const s = initState({}, () => "t");
  assert.throws(() => setStage(s, "bogus"), GateError);
});

// --- feature-status transitions (reject -> fix -> re-review loop) ---

test("setFeatureStatus drives the happy loop built->reviewed->fixed->reviewed->done", () => {
  const now = () => "2026-06-02T00:00:00.000Z";
  let s = initState({}, now);
  s.feature = { id: "F1", title: "Jump", status: "planned" };
  s = setFeatureStatus(s, "built", now);
  assert.equal(s.feature.status, "built");
  s = setFeatureStatus(s, "reviewed", now);
  assert.equal(s.feature.status, "reviewed");
  s = setFeatureStatus(s, "fixed", now); // reject -> fix
  assert.equal(s.feature.status, "fixed");
  s = setFeatureStatus(s, "reviewed", now); // re-review
  assert.equal(s.feature.status, "reviewed");
  s = setFeatureStatus(s, "done", now); // approve
  assert.equal(s.feature.status, "done");
  assert.equal(s.updatedAt, "2026-06-02T00:00:00.000Z");
});

test("setFeatureStatus is pure (does not mutate input)", () => {
  const s = initState({}, () => "t");
  s.feature = { id: "F1", title: "Jump", status: "planned" };
  const next = setFeatureStatus(s, "built", () => "t2");
  assert.equal(s.feature.status, "planned");
  assert.equal(next.feature.status, "built");
});

test("setFeatureStatus rejects an illegal jump planned->done", () => {
  const s = initState({}, () => "t");
  s.feature = { id: "F1", title: "Jump", status: "planned" };
  assert.throws(() => setFeatureStatus(s, "done", () => "t"), GateError);
});

test("setFeatureStatus rejects an illegal jump built->fixed", () => {
  const s = initState({}, () => "t");
  s.feature = { id: "F1", title: "Jump", status: "built" };
  assert.throws(() => setFeatureStatus(s, "fixed", () => "t"), GateError);
});

test("setFeatureStatus rejects an unknown status", () => {
  const s = initState({}, () => "t");
  s.feature = { id: "F1", title: "Jump", status: "planned" };
  assert.throws(() => setFeatureStatus(s, "bogus", () => "t"), GateError);
});

// --- the VERIFY EPOCH (G1/M1): feature.startedAt, the freshness anchor the Stop gate reads ---

test("setFeatureStatus stamps feature.startedAt on `built`, RE-stamps on every `fixed`, not on reviewed/done", () => {
  const at = (t) => () => t;
  let s = initState({}, at("t0"));
  s.feature = { id: "F1", title: "Jump", status: "planned" };
  assert.equal(s.feature.startedAt, undefined, "planned is the default state — no epoch yet");

  s = setFeatureStatus(s, "built", at("2026-07-13T10:00:00.000Z"));
  assert.equal(s.feature.startedAt, "2026-07-13T10:00:00.000Z", "the first epoch opens at `built`");

  s = setFeatureStatus(s, "reviewed", at("2026-07-13T11:00:00.000Z"));
  assert.equal(s.feature.startedAt, "2026-07-13T10:00:00.000Z", "review changes no code");

  // reviewed -> fixed: NEW code, so a smoke/capture from before it must go stale.
  s = setFeatureStatus(s, "fixed", at("2026-07-13T12:00:00.000Z"));
  assert.equal(s.feature.startedAt, "2026-07-13T12:00:00.000Z", "each fix opens a NEW epoch");

  s = setFeatureStatus(s, "reviewed", at("2026-07-13T13:00:00.000Z"));
  s = setFeatureStatus(s, "fixed", at("2026-07-13T14:00:00.000Z"));
  assert.equal(s.feature.startedAt, "2026-07-13T14:00:00.000Z", "and the second fix another");

  s = setFeatureStatus(s, "reviewed", at("2026-07-13T15:00:00.000Z"));
  s = setFeatureStatus(s, "done", at("2026-07-13T16:00:00.000Z"));
  assert.equal(s.feature.startedAt, "2026-07-13T14:00:00.000Z", "`done` never re-stamps the epoch");
});

test("a pre-existing feature with no startedAt is never trapped (absent = no constraint)", () => {
  const s = initState({}, () => "t");
  s.feature = { id: "F1", title: "Jump", status: "reviewed" };
  const next = setFeatureStatus(s, "done", () => "t2");
  assert.equal(next.feature.startedAt, undefined, "done alone never invents an epoch");
});

// --- fix budget (4.5/D4: per-feature attempt budget, default 3, user-raisable) ---

const cycleToReviewed = (s, now) =>
  setFeatureStatus(setFeatureStatus(s, "built", now), "reviewed", now);

test("fix budget: 3 attempts pass, the 4th throws with a stop-and-ask message", () => {
  const now = () => "t";
  let s = initState({}, now);
  s.feature = { id: "F1", title: "Jump", status: "planned" };
  s = cycleToReviewed(s, now);
  for (let i = 1; i <= 3; i++) {
    s = setFeatureStatus(s, "fixed", now);
    assert.equal(s.feature.fixAttempts, i);
    s = setFeatureStatus(s, "reviewed", now);
  }
  assert.throws(() => setFeatureStatus(s, "fixed", now), /Fix budget exhausted \(3\/3\)/);
});

test("setFixBudget raises the budget so a 4th attempt passes; rejects invalid values", () => {
  const now = () => "t";
  let s = initState({}, now);
  s.feature = { id: "F1", title: "Jump", status: "planned" };
  s = cycleToReviewed(s, now);
  for (let i = 1; i <= 3; i++)
    s = setFeatureStatus(setFeatureStatus(s, "fixed", now), "reviewed", now);
  s = setFixBudget(s, 5);
  s = setFeatureStatus(s, "fixed", now);
  assert.equal(s.feature.fixAttempts, 4);
  assert.throws(() => setFixBudget(s, 0), GateError);
  assert.throws(() => setFixBudget(s, "lots"), GateError);
});

test("legacy feature objects without budget fields default to 0 attempts / budget 3", () => {
  const now = () => "t";
  let s = initState({}, now);
  s.feature = { id: "F1", title: "Jump", status: "reviewed" }; // pre-4.5 shape
  s = setFeatureStatus(s, "fixed", now);
  assert.equal(s.feature.fixAttempts, 1);
});

test("summary + status report surface the fix counter once attempts exist", () => {
  const now = () => "t";
  let s = initState({}, now);
  s.feature = { id: "F1", title: "Jump", status: "reviewed" };
  s = setFeatureStatus(s, "fixed", now);
  assert.match(summarizeState(s), /feature=F1:fixed fix=1\/3/);
  assert.match(statusReport(s), /fix 1\/3/);
});

// --- gate stamp variants (4.2: traceability instead of prohibition) ---

test("stampGate approved-with-notes records the notes and approvedAt", () => {
  const now = () => "2026-06-11T00:00:00.000Z";
  let s = initState({}, now);
  s = stampGate(s, "A_artDirection", now, {
    variant: "approved-with-notes",
    notes: "lighten the palette in pass 2",
  });
  assert.equal(s.gates.A_artDirection.status, "approved-with-notes");
  assert.equal(s.gates.A_artDirection.notes, "lighten the palette in pass 2");
  assert.equal(s.gates.A_artDirection.approvedAt, "2026-06-11T00:00:00.000Z");
});

test("approved-with-notes without notes throws GateError", () => {
  const s = initState({}, () => "t");
  assert.throws(
    () => stampGate(s, "A_artDirection", () => "t", { variant: "approved-with-notes" }),
    GateError,
  );
});

test("stampGate rejects an unknown variant", () => {
  const s = initState({}, () => "t");
  assert.throws(
    () => stampGate(s, "A_artDirection", () => "t", { variant: "rubber-stamped" }),
    GateError,
  );
});

test("skipped-by-user records skippedAt (no approvedAt) and satisfies downstream prerequisites", () => {
  const now = () => "2026-06-11T00:00:00.000Z";
  let s = initState({}, now);
  s = stampGate(s, "A_artDirection", now, {
    variant: "skipped-by-user",
    notes: "art lock deferred",
  });
  assert.equal(s.gates.A_artDirection.status, "skipped-by-user");
  assert.equal(s.gates.A_artDirection.skippedAt, "2026-06-11T00:00:00.000Z");
  assert.equal(s.gates.A_artDirection.approvedAt, undefined);
  // B is no longer blocked by the skipped A
  s = stampGate(s, "B_gdd", now);
  assert.equal(s.gates.B_gdd.status, "approved");
});

test("skip preserves sequencing: C still requires the engine gate resolved", () => {
  const now = () => "t";
  let s = initState({}, now);
  s = stampGate(s, "A_artDirection", now);
  s = stampGate(s, "B_gdd", now);
  assert.throws(() => stampGate(s, "C_readiness", now, { variant: "skipped-by-user" }), GateError);
});

test("setStage to implementation accepts a skipped C", () => {
  const now = () => "t";
  let s = initState({}, now);
  s = stampGate(s, "A_artDirection", now);
  s = stampGate(s, "B_gdd", now);
  s = resolveEngineGate(s, "godot", "4.6", now);
  s = stampGate(s, "C_readiness", now, { variant: "skipped-by-user" });
  s = setStage(s, "implementation");
  assert.equal(s.stage, "implementation");
});

test("summarizeState shows the stamp variants compactly", () => {
  const now = () => "t";
  let s = initState({}, now);
  s = stampGate(s, "A_artDirection", now, { variant: "approved-with-notes", notes: "n" });
  s = stampGate(s, "B_gdd", now, { variant: "skipped-by-user" });
  const line = summarizeState(s);
  assert.match(line, /A=approved\+notes/);
  assert.match(line, /B=SKIPPED/);
});

// --- statusReport + nextAction (4.3: the /game-status screen) ---

test("statusReport with no state points at /new-game", () => {
  assert.match(statusReport(null), /\/new-game/);
});

test("statusReport renders gates with dates and notes, engine, and a next action", () => {
  const now = () => "2026-06-11T00:00:00.000Z";
  let s = initState({ name: "Bubble Pop" }, now);
  s = stampGate(s, "A_artDirection", now, {
    variant: "approved-with-notes",
    notes: "tone down saturation",
  });
  const r = statusReport(s);
  assert.match(r, /Bubble Pop/);
  assert.match(r, /A art-direction: approved-with-notes \(2026-06-11\) — "tone down saturation"/);
  assert.match(r, /B GDD: pending/);
  assert.match(r, /^engine: pending:godot$/m, "the intake seed carries no version (no default)");
  assert.match(r, /next: /);
});

test("statusReport in the prototype lane shows gates n/a", () => {
  const s = initState({ lane: "prototype" }, () => "t");
  assert.match(statusReport(s), /gates: n\/a \(prototype lane/);
});

test("nextAction walks the production ladder", () => {
  const now = () => "t";
  let s = initState({}, now);
  assert.match(nextAction(s), /discovery/);
  s = setStage(s, "visual-direction");
  assert.match(nextAction(s), /Gate A/);
  s = stampGate(s, "A_artDirection", now);
  assert.match(nextAction(s), /GDD/);
  s = setStage(s, "gdd");
  assert.match(nextAction(s), /Gate B/);
  s = stampGate(s, "B_gdd", now);
  assert.match(nextAction(s), /select-engine/);
  s = setStage(s, "engine-select");
  s = resolveEngineGate(s, "godot", "4.6", now);
  assert.match(nextAction(s), /gds-game-architecture/);
  s = setStage(s, "tech-design");
  assert.match(nextAction(s), /Gate C/);
  s = stampGate(s, "C_readiness", now);
  assert.match(nextAction(s), /write-plan/);
  s = setStage(s, "implementation");
  assert.match(nextAction(s), /execute-plan/);
  s.feature = { id: "F1", title: "Jump", status: "built" };
  assert.match(nextAction(s), /F1/);
});

// --- Gap-2: gate stamp auto-emits the owning-agent (Civi/Jen) perf event ---

test("gateAgentEvent maps A->jen/art-direction, B->civi/gdd; C has no owner", () => {
  assert.deepEqual(gateAgentEvent("A_artDirection", "approved"), {
    agent: "jen",
    mode: "dispatch",
    deliverable: "art-direction",
    outcome: "accepted",
    attempt: 1,
    reason: "",
  });
  assert.deepEqual(gateAgentEvent("B_gdd", "approved-with-notes", { reason: "scope-creep" }), {
    agent: "civi",
    mode: "dispatch",
    deliverable: "gdd",
    outcome: "revised",
    attempt: 1,
    reason: "scope-creep",
  });
  assert.equal(
    gateAgentEvent("C_readiness", "approved"),
    null,
    "C_readiness has no Civi/Jen owner",
  );
});

test("gateAgentEvent: approved->accepted, approved-with-notes->revised, skipped-by-user->none", () => {
  assert.equal(gateAgentEvent("A_artDirection", "approved").outcome, "accepted");
  assert.equal(gateAgentEvent("A_artDirection", "approved-with-notes").outcome, "revised");
  assert.equal(gateAgentEvent("A_artDirection", "skipped-by-user"), null, "a skip judged nothing");
  assert.equal(gateAgentEvent("B_gdd", "skipped-by-user"), null);
});

test("emitGateAgent forwards the event through appendEvent with a coerced reasonCode", async () => {
  const calls = [];
  const telemetry = {
    appendEvent: (kind, data) => {
      calls.push({ kind, data });
      return { kind, ...data };
    },
    codeFor: (_agent, code) => code || "",
  };
  await emitGateAgent("A_artDirection", "approved", { reason: "palette" }, { telemetry });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, "agent");
  assert.deepEqual(calls[0].data, {
    agent: "jen",
    mode: "dispatch",
    deliverable: "art-direction",
    outcome: "accepted",
    attempt: 1,
    reasonCode: "palette",
  });
});

test("emitGateAgent emits NOTHING for C_readiness and for a skipped gate", async () => {
  const calls = [];
  const telemetry = { appendEvent: (...a) => calls.push(a), codeFor: () => "" };
  await emitGateAgent("C_readiness", "approved", {}, { telemetry });
  await emitGateAgent("B_gdd", "skipped-by-user", {}, { telemetry });
  assert.equal(calls.length, 0);
});

test("emitGateAgent never throws when telemetry fails (the gate stamp must not break)", async () => {
  const telemetry = {
    appendEvent: () => {
      throw new Error("collector down");
    },
    codeFor: () => "",
  };
  const r = await emitGateAgent("B_gdd", "approved", {}, { telemetry });
  assert.equal(r, null, "swallows the failure and returns null");
});

test("nextAction in the prototype lane: brief, then iterate toward /promote", () => {
  const now = () => "t";
  let s = initState({ lane: "prototype" }, now);
  assert.match(nextAction(s), /game-brief/);
  s = setStage(s, "implementation");
  s = { ...s, engine: { engineGate: "resolved", engine: "godot", engineVersion: "4.6" } };
  assert.match(nextAction(s), /\/promote/);
});

// --- engine version reconcile (single-source upgrade path) ---
import { setEngineVersion } from "./scope-state.mjs";

test("setEngineVersion changes only the version, keeps the gate + engine", () => {
  const s = { engine: { engineGate: "resolved", engine: "godot", engineVersion: "4.6" } };
  const n = setEngineVersion(s, "4.7", () => "T");
  assert.equal(n.engine.engineVersion, "4.7");
  assert.equal(n.engine.engineGate, "resolved");
  assert.equal(n.engine.engine, "godot");
  assert.equal(n.updatedAt, "T");
});

// --- growth line (/game-status + resume summary) ---
import { setGrowthVerdict, stampGrowthModelProposed } from "./scope-state.mjs";

test("statusReport shows the growth line (verdict + roas), else 'not modeled'", () => {
  const base = initState({ name: "T" }, () => "2026-07-24T00:00:00.000Z");
  assert.match(statusReport(base), /growth: not modeled/);
  const withV = setGrowthVerdict(base, { verdict: "marginal", roas: 0.94, evaluationDay: 7 });
  assert.match(statusReport(withV), /growth: marginal \(roas 0\.94\)/);
  assert.match(summarizeState(withV), /growth=marginal/);
});

// The proposed-but-no-verdict mid-state: Dani published the positioning page, growth-review has not
// run yet. Mirrors the economy ladder (scope-state-economy.test.mjs) so the middle rung is covered.
test("statusReport + summary show the growth proposed mid-state (no verdict yet)", () => {
  const base = initState({ name: "T" }, () => "2026-07-24T00:00:00.000Z");
  assert.ok(!summarizeState(base).includes("growth="));
  const proposed = stampGrowthModelProposed(
    base,
    { registryPage: "growth-positioning" },
    () => "2026-07-24T00:00:00.000Z",
  );
  assert.ok(statusReport(proposed).includes("growth: proposed — review at growth-positioning"));
  assert.ok(summarizeState(proposed).includes("growth=proposed"));
});

// ── loadStateStrict: absent is null, present-but-corrupt THROWS (terra C2) ───────────────────
import { mkdirSync as _mkd, rmSync as _rm, writeFileSync as _wf } from "node:fs";
import { join as _join } from "node:path";
import { makeTempDir as _tmp } from "./lib/test-tmp.mjs";
import { loadStateStrict } from "./scope-state.mjs";

test("loadStateStrict: an ABSENT ledger is null, a PRESENT-but-corrupt one THROWS (never null)", () => {
  const root = _tmp("lss-");
  const p = _join(root, "scope-state.json");
  assert.equal(loadStateStrict(p), null, "absent => null (an ordinary repo)");
  _mkd(root, { recursive: true });
  _wf(p, "{ not json");
  assert.throws(
    () => loadStateStrict(p),
    /present but unreadable/,
    "corrupt must NOT collapse to null",
  );
  _wf(p, JSON.stringify({ project: { mode: "reference" } }));
  assert.deepEqual(loadStateStrict(p), { project: { mode: "reference" } });
  _rm(root, { recursive: true, force: true });
});

// --- /game-status panel: the pending offers the SessionStart banner may collapse ---

test("scope-state --status lists pending offers, and says so when there are none", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, rmSync, writeFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  const { RECONCILE_PENDING, SCOPE_STATE } = await import("./paths.mjs");
  const cli = join(dirname(fileURLToPath(import.meta.url)), "scope-state.mjs");
  const tmp = makeTempDir("game-status-offers-");
  try {
    mkdirSync(join(tmp, dirname(SCOPE_STATE)), { recursive: true });
    const s = { ...initState({ name: "T" }, () => "t"), designIntent: { genre: "casino" } };
    writeFileSync(join(tmp, SCOPE_STATE), JSON.stringify(s));
    const run = () =>
      execFileSync(process.execPath, [cli, "--status"], {
        windowsHide: true,
        cwd: tmp,
        env: { ...process.env, HARNESS_PROJECT_DIR: tmp },
        encoding: "utf8",
      });
    assert.match(run(), /^offers: none pending$/m);
    writeFileSync(join(tmp, RECONCILE_PENDING), "");
    const out = run();
    assert.match(out, /^offers:$/m);
    assert.match(out, /^ {2}\[reconcile\] Pending/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// --- Task 5: an untested-forward engine version is labelled until the project verifies it ---
test("summarizeState/statusReport label an untested engine version", () => {
  const s = initState({}, () => "t");
  const at = (v) => ({
    ...s,
    engine: { engineGate: "resolved", engine: "godot", engineVersion: v },
  });
  assert.match(summarizeState(at("4.9")), /engine=resolved:godot 4\.9 \(untested\)/);
  assert.doesNotMatch(summarizeState(at("4.9"), { verified: true }), /\(untested\)/);
  assert.doesNotMatch(summarizeState(at("4.7")), /\(untested\)/);
  assert.doesNotMatch(summarizeState(at("4.8")), /\(untested\)/);
  assert.match(statusReport(at("4.9")), /^engine: resolved:godot 4\.9 \(untested\)$/m);
  assert.doesNotMatch(statusReport(at("4.9"), { verified: true }), /\(untested\)/);
  assert.doesNotMatch(statusReport(at("4.7")), /\(untested\)/);
});

test("initState seeds no engine version (no default for any engine)", () => {
  assert.equal(initState({}).engine.engineVersion, null);
});
