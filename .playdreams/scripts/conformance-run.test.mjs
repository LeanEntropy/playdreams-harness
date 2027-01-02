import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bindingVerdict,
  buildObservations,
  EXIT,
  gateConformance,
  observationFor,
  readDeviceRun,
  runHeadlessReplay,
} from "./conformance-run.mjs";
import { encodeMarkerLines, PROBE_SCHEMA_VERSION, scenarioSetSha } from "./probe-markers.mjs";

const FPS_24 = 145 / 6;
const REGION = {
  measuredRegion: { label: "scoreNum", x: 228, y: 70, w: 130, h: 44 },
  edges: { start: "first-motion", end: "motion-ceases" },
  captureFps: FPS_24,
};

// A miniature trace with one rule, one outcome, one region-bound duration and one lockout.
function reference() {
  return {
    limits: { fps: FPS_24 },
    tolerances: { durationS: 0.04, scoreExact: true, lockoutBound: "upper" },
    claims: [
      { id: "RULE-001", loadBearing: true },
      { id: "RULE-002", loadBearing: true },
      { id: "FEEL-001", loadBearing: true, ...REGION },
      { id: "LOCK-001", loadBearing: true },
    ],
    actions: [
      {
        id: "ACT-001",
        expect: [{ claimId: "RULE-001", kind: "state-transition", from: "idle", to: "collecting" }],
      },
      {
        id: "ACT-002",
        expect: [
          { claimId: "RULE-002", kind: "outcome", field: "score.delta", value: 250 },
          {
            claimId: "FEEL-001",
            kind: "duration",
            field: "anim.scoreCountUp",
            valueS: 0.2276,
            ...REGION,
          },
          { claimId: "LOCK-001", kind: "input-lockout", forS: 0.4552 },
        ],
      },
    ],
  };
}
// What a driver that answers everything correctly returns, per scenario.
// NOTE the grouping trace-golden.mjs applies and this must obey: only a `score*` field routes to
// `scoring`, so the animation duration belongs to `valid_match`. Layer B and Layer C read the same
// grouping precisely so a driver written for the GUT suite also answers the replay.
// A duration is answered with an OBSERVED interval, never a declared constant (duration-evidence.mjs):
// a bare number would score `untestable` here, which is the point of that module.
const measured = (valueS) => ({
  valueS,
  evidence: "observed",
  startS: 0.1,
  endS: 0.1 + valueS,
  frames: 11,
  source: "process-frame sampler",
});
const goodScenarios = () => ({
  valid_match: { state: "collecting", state_from: "idle", "anim.scoreCountUp": measured(0.2276) },
  scoring: { "score.delta": 250 },
  input_lockout: { input_lockout_s: 0 },
});

test("observationFor maps each expectation kind onto the comparator's shape", () => {
  assert.deepEqual(
    observationFor(
      { kind: "state-transition", from: "idle" },
      { state: "collecting", state_from: "idle" },
    ),
    { from: "idle", to: "collecting", atS: undefined },
  );
  assert.deepEqual(
    observationFor({ kind: "outcome", field: "score.delta" }, { "score.delta": 250 }),
    {
      value: 250,
    },
  );
  // A duration carries the build's answer VERBATIM alongside the normalized value, because whether
  // it is a measurement or a config echo is decided downstream in duration-evidence.mjs.
  assert.deepEqual(observationFor({ kind: "duration", field: "d" }, { d: "0.3" }), {
    valueS: 0.3,
    raw: "0.3",
    scenarioEvidence: null,
  });
  assert.deepEqual(
    observationFor(
      { kind: "duration", field: "d" },
      { d: measured(0.3), _durationEvidence: "observed" },
    ),
    { valueS: 0.3, raw: measured(0.3), scenarioEvidence: "observed" },
  );
  assert.deepEqual(observationFor({ kind: "input-lockout" }, { input_lockout_s: 0.1 }), {
    forS: 0.1,
  });
});

test("a field the build did not expose yields NO observation (which scores untestable, not pass)", () => {
  assert.equal(observationFor({ kind: "outcome", field: "score.delta" }, {}), undefined);
  assert.equal(observationFor({ kind: "duration", field: "d" }, undefined), undefined);
});

// ── FINDING #2 — the oracle must never supply its own answer ─────────────────

test("NEGATIVE: a build exposing only the DESTINATION state cannot pass a transition claim", () => {
  // The observation must not borrow `expect.from`. Before the fix this returned {from:"idle"} and
  // the whole rule passed on a build that never said where it came from.
  const obs = observationFor({ kind: "state-transition", from: "idle" }, { state: "collecting" });
  assert.equal(obs.from, undefined, "the expected source state is never substituted");

  const s = goodScenarios();
  s.valid_match = { state: "collecting", "anim.scoreCountUp": 0.2276 }; // no state_from
  const res = gateConformance({
    reference: reference(),
    run: { binding: "artifact", artifactHash: "h", ...buildObservations(reference(), s) },
  });
  const row = res.compare.rows.find((r) => r.claimId === "RULE-001");
  assert.equal(row.verdict, "untestable");
  assert.match(row.detail, /never substituted/);
  assert.equal(res.status, "fail", "an untestable LOAD-BEARING rule blocks");
});

test("NEGATIVE: a TIMED transition with no timestamp is untestable — a missing time never meets a deadline", () => {
  const ref2 = reference();
  ref2.actions[0].expect[0].byS = 0.05;
  const s = goodScenarios(); // exposes state + state_from but no state_at_s
  const res = gateConformance({
    reference: ref2,
    run: { binding: "artifact", artifactHash: "h", ...buildObservations(ref2, s) },
  });
  const row = res.compare.rows.find((r) => r.claimId === "RULE-001");
  assert.equal(row.verdict, "untestable");
  assert.match(row.detail, /never met a deadline/);
  assert.equal(res.status, "fail");
});

test("NEGATIVE: malformed timing is a FAILURE, not a tolerance", () => {
  const ref2 = reference();
  ref2.actions[0].expect[0].byS = 0.05;
  const s = goodScenarios();
  s.valid_match = { ...s.valid_match, state_at_s: "not-a-number" };
  const res = gateConformance({
    reference: ref2,
    run: { binding: "artifact", artifactHash: "h", ...buildObservations(ref2, s) },
  });
  assert.equal(res.compare.rows.find((r) => r.claimId === "RULE-001").verdict, "fail");
});

// ── FINDING #7 — the verdict must be bound to a real, frozen trace ───────────

test("NEGATIVE: an EMPTY trace cannot mint a pass", () => {
  const empty = { claims: [], actions: [], tolerances: {} };
  const res = gateConformance({
    reference: empty,
    run: { binding: "artifact", artifactHash: "h", observations: {}, scenariosObserved: [] },
    expectedArtifactHash: "h",
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, "unverifiable");
  assert.match(res.reason, /no claims/);
});

test("NEGATIVE: a trace with claims but NO load-bearing claim is not a contract", () => {
  const ref2 = reference();
  for (const c of ref2.claims) c.loadBearing = false;
  const res = gateConformance({
    reference: ref2,
    run: {
      binding: "artifact",
      artifactHash: "h",
      ...buildObservations(ref2, goodScenarios()),
    },
    expectedArtifactHash: "h",
  });
  assert.equal(res.ok, false);
  assert.match(res.reason, /no load-bearing claims/);
});

test("NEGATIVE: a run that exercised NO golden scenario is unverifiable, not a vacuous pass", () => {
  const res = gateConformance({
    reference: reference(),
    run: { binding: "artifact", artifactHash: "h", observations: {}, scenariosObserved: [] },
    expectedArtifactHash: "h",
  });
  assert.equal(res.ok, false);
  assert.match(res.reason, /exercised none of the/);
});

test("NEGATIVE: a trace that fails its own validator is refused before any comparison", () => {
  const res = gateConformance({
    reference: reference(),
    run: {
      binding: "artifact",
      artifactHash: "h",
      ...buildObservations(reference(), goodScenarios()),
    },
    expectedArtifactHash: "h",
    validate: () => ({ ok: false, errors: ["RULE-001: empty refs[]"], blocking: [] }),
  });
  assert.equal(res.status, "unverifiable");
  assert.match(res.reason, /does not validate/);
  assert.equal(res.compare, null, "nothing is graded against a trace that does not validate");
});

test("NEGATIVE: a verdict whose trace is not the FROZEN contract is unverifiable", () => {
  const built = buildObservations(reference(), goodScenarios());
  const res = gateConformance({
    reference: reference(),
    run: { binding: "artifact", artifactHash: "h", ...built },
    expectedArtifactHash: "h",
    contract: {
      referenceTraceSha: "sha256:someone-elses-trace",
      scenarioSetSha: "sha256:x",
      tolerancePolicySha: "sha256:y",
      loadBearingMapSha: "sha256:z",
    },
  });
  assert.equal(res.status, "unverifiable");
  assert.match(res.reason, /not the frozen approved contract/);
});

test("the digests a verdict must carry are computed for every run", () => {
  const res = gateConformance({
    reference: reference(),
    run: {
      binding: "artifact",
      artifactHash: "h",
      ...buildObservations(reference(), goodScenarios()),
    },
    expectedArtifactHash: "h",
  });
  for (const k of [
    "referenceTraceSha",
    "scenarioSetSha",
    "tolerancePolicySha",
    "loadBearingMapSha",
  ])
    assert.match(res.digests[k], /^sha256:[0-9a-f]{64}$/);
  assert.equal(res.digests.mandatoryClaims, 4);
});

test("buildObservations keys per action so one claim asserted twice is not read once", () => {
  const built = buildObservations(reference(), goodScenarios());
  assert.ok("ACT-001/RULE-001" in built.observations);
  assert.ok("ACT-002/RULE-002" in built.observations);
  assert.deepEqual(built.unexposed, []);
});

test("a scenario the build never ran puts its claims into unexposed", () => {
  const s = goodScenarios();
  delete s.input_lockout;
  const built = buildObservations(reference(), s);
  assert.deepEqual(built.unexposed, ["LOCK-001"]);
  const res = gateConformance({
    reference: reference(),
    run: { binding: "artifact", artifactHash: "sha256:a", ...built },
  });
  const lock = res.compare.rows.find((r) => r.claimId === "LOCK-001");
  assert.equal(lock.verdict, "untestable");
  assert.equal(res.status, "fail", "an untestable LOAD-BEARING claim blocks");
});

// ── the artifact-binding rule ────────────────────────────────────────────────

test("a SOURCE-bound replay can never satisfy the artifact-bound gate", () => {
  const built = buildObservations(reference(), goodScenarios());
  const res = gateConformance({
    reference: reference(),
    run: { binding: "source", project: "C:/x", ...built },
  });
  assert.equal(res.status, "unverifiable");
  assert.equal(res.ok, false);
  assert.match(res.reason, /grades the SOURCE, not the packaged artifact/);
  // The per-claim table is still produced — it is useful, it is just not artifact evidence.
  assert.equal(res.compare.rows.length, 4);
  // 3, not 4: FEEL-001's 0.2276 s claim is under the gating cutoff, so it is
  // MEASURED and reported rather than passed. Nothing regressed — the gate
  // stopped pretending it had decided an animation length nobody can perceive.
  assert.equal(res.compare.counts.pass, 3);
  assert.equal(res.compare.counts.measured, 1);
});

test("a run bound to a DIFFERENT artifact is unverifiable, not a pass", () => {
  const built = buildObservations(reference(), goodScenarios());
  const res = gateConformance({
    reference: reference(),
    run: { binding: "artifact", artifactHash: "sha256:other", ...built },
    expectedArtifactHash: "sha256:this",
  });
  assert.equal(res.status, "unverifiable");
  assert.match(res.reason, /not evidence about this one/);
});

test("an artifact-bound run with no digest recorded is refused", () => {
  assert.equal(bindingVerdict({ binding: "artifact" }).ok, false);
  assert.equal(bindingVerdict(undefined).ok, false);
});

test("a matching artifact digest passes the binding check and the gate decides on the claims", () => {
  const built = buildObservations(reference(), goodScenarios());
  const res = gateConformance({
    reference: reference(),
    run: { binding: "artifact", artifactHash: "sha256:this", ...built },
    expectedArtifactHash: "sha256:this",
  });
  assert.equal(res.status, "pass");
  assert.equal(res.binding, "artifact");
  // 0.75: the sub-cutoff duration is measured, not decided, and `measured` is
  // deliberately NOT counted as coverage — a number you can read is not a verdict.
  assert.equal(res.compare.coverage, 0.75);
  assert.equal(res.compare.measuredNotGated, 1);
});

// ── what a failure looks like ────────────────────────────────────────────────

test("a state-transition mismatch fails with the CLAIM ID in the message", () => {
  const s = goodScenarios();
  s.valid_match = { state: "idle", state_from: "idle" };
  const res = gateConformance({
    reference: reference(),
    run: { binding: "artifact", artifactHash: "h", ...buildObservations(reference(), s) },
  });
  assert.equal(res.status, "fail");
  assert.ok(res.compare.blocking.some((b) => b.startsWith("RULE-001")));
  assert.match(res.compare.rows.find((r) => r.claimId === "RULE-001").detail, /RULE-001/);
});

test("a sub-cutoff duration is measured end-to-end, and never fails the gate", () => {
  // FEEL-001 is a 0.2276 s claim: below GATING_MIN_CLAIM_S, so no delta this
  // build could produce turns into a fail. The number still reaches the row.
  for (const observedS of [0.2276 + 0.03, 0.56]) {
    const s = goodScenarios();
    s.valid_match["anim.scoreCountUp"] = measured(observedS);
    const res = gateConformance({
      reference: reference(),
      run: { binding: "artifact", artifactHash: "h", ...buildObservations(reference(), s) },
    });
    const row = res.compare.rows.find((r) => r.claimId === "FEEL-001");
    assert.equal(row.verdict, "measured", `${observedS}s`);
    assert.equal(row.actual, observedS);
    assert.equal(res.status, "pass", "a measured row is load-bearing but cannot block");
  }
  // ...but a 3x disagreement is still shouted about, without blocking.
  const wild = goodScenarios();
  wild.valid_match["anim.scoreCountUp"] = measured(3);
  const res = gateConformance({
    reference: reference(),
    run: { binding: "artifact", artifactHash: "h", ...buildObservations(reference(), wild) },
  });
  assert.equal(res.compare.outliers.length, 1);
  assert.match(res.compare.outliers[0], /FEEL-001/);
  assert.equal(res.status, "pass");
});

test("a GATED duration still passes inside its window and fails outside it", () => {
  // The same machinery on a claim long enough to gate: 2.0 s, window 0.5 s.
  const long = () => {
    const t = reference();
    t.actions[1].expect[1].valueS = 2.0;
    return t;
  };
  for (const [observedS, verdict] of [
    [2.3, "pass"],
    [2.8, "fail"],
  ]) {
    const s = goodScenarios();
    s.valid_match["anim.scoreCountUp"] = measured(observedS);
    const res = gateConformance({
      reference: long(),
      run: { binding: "artifact", artifactHash: "h", ...buildObservations(long(), s) },
    });
    assert.equal(res.compare.rows.find((r) => r.claimId === "FEEL-001").verdict, verdict);
  }
});

test("input lockout is compared as an UPPER bound, so a shorter lockout passes", () => {
  const s = goodScenarios();
  s.input_lockout = { input_lockout_s: 0.0 };
  const res = gateConformance({
    reference: reference(),
    run: { binding: "artifact", artifactHash: "h", ...buildObservations(reference(), s) },
  });
  const row = res.compare.rows.find((r) => r.claimId === "LOCK-001");
  assert.equal(row.verdict, "pass");
  assert.equal(row.bound, "upper");
});

// ── the two impure sources, with injected runners ────────────────────────────

// The probe payload must carry the launch's own run id plus its identity fields; readDeviceRun asks
// for them with requireRunId, so a stale or foreign payload cannot be stapled to this artifact.
const probePayload = (runId, over = {}) => ({
  runId,
  package: "com.x.y",
  versionCode: 42,
  probeSchemaVersion: PROBE_SCHEMA_VERSION,
  scenarioSetSha: scenarioSetSha(["valid_match", "scoring", "input_lockout"]),
  scenarios: goodScenarios(),
  ...over,
});

test("readDeviceRun decodes the probe payload out of logcat and binds it to the artifact", () => {
  const runId = "run-abc123";
  const log = encodeMarkerLines("conformance", probePayload(runId), { runId }).join("\n");
  const out = readDeviceRun({
    serial: "S1",
    artifactHash: "sha256:this",
    runId,
    exec: () => ({ code: 0, stdout: log }),
  });
  assert.equal(out.ok, true);
  assert.equal(out.binding, "artifact");
  assert.equal(out.artifactHash, "sha256:this");
  assert.deepEqual(Object.keys(out.scenarios), ["valid_match", "scoring", "input_lockout"]);
});

test("no probe payload on the device is UNVERIFIABLE with binding none — never an empty pass", () => {
  const out = readDeviceRun({
    serial: "S1",
    runId: "run-abc123",
    exec: () => ({ code: 0, stdout: "nothing" }),
  });
  assert.equal(out.ok, false);
  assert.equal(out.binding, "none");
  assert.match(out.reason, /no conformance payload in logcat/);
  assert.equal(EXIT.unverifiable, 2);
});

// ── FINDING #3 — the probe channel must not accept unbound or stale evidence ──

test("NEGATIVE: a STALE payload from a previous launch is not read as this launch's evidence", () => {
  const stale = encodeMarkerLines("conformance", probePayload("run-OLD"), {
    runId: "run-OLD",
  }).join("\n");
  const out = readDeviceRun({
    serial: "S1",
    artifactHash: "sha256:this",
    runId: "run-NEW",
    exec: () => ({ code: 0, stdout: stale }),
  });
  assert.equal(out.ok, false, "a payload from another run must not bind to this artifact");
  assert.equal(out.binding, "none");
});

test("NEGATIVE: readDeviceRun with NO run id refuses rather than taking the last thing in the log", () => {
  const log = encodeMarkerLines("conformance", probePayload("run-x"), { runId: "run-x" }).join(
    "\n",
  );
  const out = readDeviceRun({
    serial: "S1",
    artifactHash: "sha256:this",
    exec: () => ({ code: 0, stdout: log }),
  });
  assert.equal(out.ok, false);
  assert.match(out.reason, /REQUIRES a run id|no conformance payload/);
});

test("readDeviceRun filters logcat by PID when one is known", () => {
  const runId = "run-pid";
  const log = encodeMarkerLines("conformance", probePayload(runId), { runId }).join("\n");
  let seen = null;
  readDeviceRun({
    serial: "S1",
    artifactHash: "sha256:this",
    runId,
    pid: 4242,
    exec: (_cmd, args) => {
      seen = args;
      return { code: 0, stdout: log };
    },
  });
  assert.ok(seen.includes("--pid=4242"));
});

test("runHeadlessReplay imports first, then runs the shipped probe, and labels itself source-bound", async () => {
  const calls = [];
  const out = await runHeadlessReplay({
    project: "C:/proj",
    godotBin: "godot",
    importFn: async (o) => {
      calls.push(["import", o.projectDir]);
      return { ok: true, status: "complete" };
    },
    exec: (_cmd, args) => {
      calls.push(args);
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls[0],
    ["import", "C:/proj"],
    "the shared warmup import runs before the probe",
  );
  assert.ok(calls[1].some((a) => a.endsWith("conformance_probe.gd")));
  assert.ok(calls[1].some((a) => a.startsWith("--out=")));
  assert.equal(out.ok, false, "no result file was written by the stub");
  assert.equal(out.binding, "source");
});

test("runHeadlessReplay: an incomplete import never runs the probe and is not ok", async () => {
  let probed = false;
  const out = await runHeadlessReplay({
    project: "C:/proj",
    importFn: async () => ({ ok: false, status: "incomplete", reason: "the import pass exited 1" }),
    exec: () => {
      probed = true;
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(probed, false);
  assert.equal(out.ok, false);
  assert.match(out.reason, /import did not complete: the import pass exited 1/);
});
