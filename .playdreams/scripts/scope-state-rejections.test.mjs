// Gate rejections, attempts and gate-event attribution (agent base/role-layer plan Task 6.2): a "no"
// at Gate A/B/C is recorded (notes verbatim, a reason code), the gate stays pending, and every agent
// event of that gate carries its attempt number and the deliverable's recorded revision.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readFeedback } from "./lib/agent-feedback.mjs";
import { recordDeliverables } from "./lib/persona-rev.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { emitGateAgent, GateError, gateAgentEvent, initState, stampGate } from "./scope-state.mjs";
import {
  emitGateDecision,
  emitRejection,
  GATE_C_REASON_CODES,
  gateAttempt,
  gateAttribution,
  gateRejections,
  REJECTIONS_KEY,
  recordRejection,
} from "./scope-state-rejections.mjs";

const R1 = { role: "1".repeat(12), base: "2".repeat(12), deps: "3".repeat(12) };
const T = () => "2026-11-23T00:00:00.000Z";
const marker = (id, r) =>
  `---\nname: ${id}\n---\n<!-- GENERATED from .playdreams/personas/${id}/agent.md role=${r.role} base=${r.base} deps=${r.deps} -- do not edit -->\n`;

function project() {
  const root = makeTempDir("pd-rej-");
  const w = (rel, text) => {
    nodeFs.mkdirSync(nodePath.dirname(nodePath.join(root, rel)), { recursive: true });
    nodeFs.writeFileSync(nodePath.join(root, rel), text);
  };
  return { root, w };
}
const fakeTelemetry = (events) => ({
  appendEvent: (kind, data) => {
    events.push({ kind, ...data });
    return data;
  },
  codeFor: (_agent, code) => code ?? "",
});
const pendingB = () => stampGate(initState({ name: "T" }, T), "A_artDirection", T);

test("two rejections then approval: rejected (1), rejected (2), accepted (3), each attributed", async () => {
  const { root, w } = project();
  w(".agents/skills/civi/role.md", marker("civi", R1));
  w("docs/GDD.md", "# GDD\n");
  recordDeliverables("civi", { root });
  const events = [];
  const deps = { telemetry: fakeTelemetry(events) };
  let s = pendingB();
  for (const notes of ["too broad", "pillar two is missing"]) {
    s = recordRejection(s, "B_gdd", { notes, reason: "scope-creep" }, T);
    assert.equal(s.gates.B_gdd.status, "pending", "a rejection never stamps the gate");
    await emitRejection(s, "B_gdd", { root }, deps);
  }
  const fields = gateAttribution("B_gdd", { root });
  await emitGateAgent("B_gdd", "approved", { attempt: gateAttempt(s, "B_gdd"), fields }, deps);
  assert.deepEqual(
    events.map((e) => [e.outcome, e.attempt]),
    [
      ["rejected", 1],
      ["rejected", 2],
      ["accepted", 3],
    ],
  );
  for (const e of events) {
    assert.equal(e.kind, "agent");
    assert.equal(e.agent, "civi");
    assert.equal(e.deliverable, "gdd");
    assert.equal(e.revSource, "deliverable");
    assert.deepEqual([e.roleRev, e.baseRev, e.depsRev], [R1.role, R1.base, R1.deps]);
    assert.match(e.ref, /^gdd@[0-9a-f]{12}$/);
  }
  assert.equal(events[0].reasonCode, "scope-creep");
});

test("notes are stored verbatim with the reason code and the attempt", () => {
  const notes = '  Keep the "cozy" tone — but this\nreads like a spreadsheet.  ';
  const s = recordRejection(pendingB(), "B_gdd", { notes, reason: "pillar-mismatch" }, T);
  assert.deepEqual(gateRejections(s, "B_gdd"), [
    { ts: T(), notes, reasonCode: "pillar-mismatch", attempt: 1 },
  ]);
  assert.equal(gateAttempt(s, "B_gdd"), 2);
});

test("an older ledger (no rejections key) reads as zero rejections, attempt 1", () => {
  const s = pendingB();
  assert.equal(s[REJECTIONS_KEY], undefined);
  assert.deepEqual(gateRejections(s, "A_artDirection"), []);
  assert.equal(gateAttempt(s, "B_gdd"), 1);
  assert.equal(gateAgentEvent("B_gdd", "approved").attempt, 1, "no attempt given: 1, as before");
});

test("refusals: an unknown or already-stamped gate, missing notes, missing reason", () => {
  const s = pendingB();
  const ok = { notes: "n", reason: "other" };
  assert.throws(() => recordRejection(s, "Z_nope", ok, T), GateError);
  assert.throws(() => recordRejection(s, "A_artDirection", ok, T), /already/);
  assert.throws(() => recordRejection(s, "B_gdd", { reason: "other" }, T), /notes/);
  assert.throws(() => recordRejection(s, "B_gdd", { notes: "n" }, T), /--reason/);
  assert.throws(
    () => recordRejection(s, "C_readiness", { notes: "n" }, T),
    /Gate C's reason codes/,
  );
});

test("a deliverable with no recorded revision attributes as unknown; never throws", async () => {
  const { root } = project();
  assert.deepEqual(gateAttribution("B_gdd", { root }), { revSource: "unknown" });
  assert.deepEqual(gateAttribution("C_readiness", { root }), { revSource: "unknown" });
  const events = [];
  const s = recordRejection(pendingB(), "B_gdd", { notes: "n", reason: "other" }, T);
  await emitRejection(s, "B_gdd", { root }, { telemetry: fakeTelemetry(events) });
  assert.equal(events[0].revSource, "unknown");
  assert.equal(await emitRejection(s, "B_gdd", { root }, { telemetry: null }), null);
});

test("CLI: record-rejection keeps the gate pending and stores the verbatim notes", () => {
  const { root, w } = project();
  w(SCOPE_STATE, JSON.stringify(pendingB()));
  const cli = nodePath.join(nodePath.dirname(fileURLToPath(import.meta.url)), "scope-state.mjs");
  const run = (...args) =>
    execFileSync(process.execPath, [cli, "record-rejection", ...args], {
      windowsHide: true,
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const out = run(
    "--gate",
    "B_gdd",
    "--notes",
    "not yet — the loop is unclear",
    "--reason",
    "unclear-spec",
  );
  assert.match(out, /gate B_gdd: rejection 1 recorded \(still pending\)/);
  const s = JSON.parse(nodeFs.readFileSync(nodePath.join(root, SCOPE_STATE), "utf8"));
  assert.equal(s.gates.B_gdd.status, "pending");
  assert.equal(gateRejections(s, "B_gdd")[0].notes, "not yet — the loop is unclear");
  assert.throws(() => run("--gate", "B_gdd", "--notes", "x"), /--reason/);
  // Task 6.3: the rejection is also a human-direct feedback row with the verbatim notes.
  const [row] = readFeedback({ root });
  assert.deepEqual(
    [row.role, row.kind, row.trust, row.deliverable, row.reasonCode, row.text],
    [
      "civi",
      "gate-rejected",
      "human-direct",
      "gdd",
      "unclear-spec",
      "not yet — the loop is unclear",
    ],
  );
});

test("a gate stamp's feedback row: human-decision, human-direct with notes, nothing on a skip", async () => {
  const { root } = project();
  const deps = { telemetry: fakeTelemetry([]) };
  const s = pendingB();
  await emitGateDecision(s, "B_gdd", "approved", { root }, deps);
  await emitGateDecision(
    s,
    "B_gdd",
    "approved-with-notes",
    { root, notes: "ok, trim act 3", reason: "scope-creep" },
    deps,
  );
  await emitGateDecision(s, "B_gdd", "skipped-by-user", { root }, deps);
  const rows = readFeedback({ root });
  assert.deepEqual(
    rows.map((r) => [r.kind, r.trust, r.text, r.revSource]),
    [
      ["gate-approved", "human-decision", undefined, "unknown"],
      ["gate-approved", "human-direct", "ok, trim act 3", "unknown"],
    ],
  );
});

test("Gate C: a rejection is ledger-only — stored, counted, no agent event, no feedback row", async () => {
  const { root } = project();
  const events = [];
  const deps = { telemetry: fakeTelemetry(events) };
  let s = pendingB();
  s = recordRejection(
    s,
    "C_readiness",
    { notes: "stories miss the save system", reason: "missing-coverage" },
    T,
  );
  s = recordRejection(s, "C_readiness", { notes: "x", reason: "scope-creep" }, T);
  assert.equal(s.gates.C_readiness.status, "pending");
  assert.deepEqual(gateRejections(s, "C_readiness"), [
    { ts: T(), notes: "stories miss the save system", reasonCode: "missing-coverage", attempt: 1 },
    { ts: T(), notes: "x", reasonCode: "other", attempt: 2 },
  ]);
  assert.equal(gateAttempt(s, "C_readiness"), 3);
  assert.equal(gateAttempt(s, "B_gdd"), 1, "C's rejections never count toward B");
  assert.equal(await emitRejection(s, "C_readiness", { root }, deps), null);
  assert.equal(await emitGateDecision(s, "C_readiness", "approved", { root }, deps), null);
  assert.deepEqual(events, [], "no agent event");
  assert.deepEqual(readFeedback({ root }), [], "no feedback row");
  assert.deepEqual(GATE_C_REASON_CODES.at(-1), "other");
});

test("CLI: record-rejection --gate C_readiness stores the ledger row and needs --reason", () => {
  const { root, w } = project();
  w(SCOPE_STATE, JSON.stringify(pendingB()));
  const cli = nodePath.join(nodePath.dirname(fileURLToPath(import.meta.url)), "scope-state.mjs");
  const run = (...args) =>
    execFileSync(process.execPath, [cli, "record-rejection", ...args], {
      windowsHide: true,
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  assert.throws(
    () => run("--gate", "C_readiness", "--notes", "x"),
    (e) =>
      /Gate C outcome "rejected" needs --reason <code>, one of: missing-coverage/.test(e.stderr),
  );
  const out = run("--gate", "C_readiness", "--notes", "not buildable", "--reason", "infeasible");
  assert.match(out, /gate C_readiness: rejection 1 recorded \(still pending\)/);
  const s = JSON.parse(nodeFs.readFileSync(nodePath.join(root, SCOPE_STATE), "utf8"));
  assert.deepEqual(
    gateRejections(s, "C_readiness").map((r) => [r.notes, r.reasonCode, r.attempt]),
    [["not buildable", "infeasible", 1]],
  );
  assert.deepEqual(readFeedback({ root }), []);
});

test("_telemetry.md lists exactly Gate C's reason codes", () => {
  const doc = nodeFs.readFileSync(
    nodePath.join(
      nodePath.dirname(fileURLToPath(import.meta.url)),
      "../agent-extensions/_telemetry.md",
    ),
    "utf8",
  );
  const line = doc.split("\n").find((l) => l.includes("Gate C reason codes:"));
  assert.ok(line, "a Gate C reason codes line");
  const listed = /`([^`]+)`/.exec(line)[1].split(" ");
  assert.deepEqual([...listed, "other"], [...GATE_C_REASON_CODES]);
});
