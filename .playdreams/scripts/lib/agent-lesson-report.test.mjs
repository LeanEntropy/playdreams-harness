// 2.6 — the local counts: applied / sent / withheld / local-only / rolled-back per role, proof class
// and flag; staging drops per reason; used / wrong / confirms / moved marks per record. No telemetry
// is read, nothing is sent, and there is no acceptance advisory (nobody in a project decides).
import assert from "node:assert/strict";
import { test } from "node:test";
import { KNOWLEDGE_EXPORTED } from "../field-knowledge.mjs";
import { writeCandidate } from "../lesson-events.mjs";
import { project, put } from "./agent-lesson.fixtures.test.mjs";
import * as report from "./agent-lesson-report.mjs";
import { STAGE_STATS } from "./agent-lesson-stage.mjs";
import { MARKS, WITHHELD } from "./agent-lesson-store.mjs";

const { agentLessonCounts, renderAgentLessons } = report;
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const cand = (id, role, proof, flags, fingerprint, status = "applied", sendable = true) => ({
  id,
  kind: "agent-lesson",
  status,
  role,
  proof,
  flags,
  fingerprint,
  kb: { sendable },
  lesson: "x",
});

function fixture() {
  const root = project();
  writeCandidate(root, cand("L-20261026-000001", "jen", "feature-done", [], "f1"));
  writeCandidate(root, cand("L-20261026-000002", "jen", "unproven", ["tuned-value"], "f2"));
  writeCandidate(
    root,
    cand("L-20261026-000003", "engineering", "unproven", [], "f3", "applied", false),
  );
  writeCandidate(root, cand("L-20261026-000004", "civi", "unproven", [], "f4", "rolled-back"));
  writeCandidate(root, cand("L-20261026-000005", "civi", "unproven", [], "f5", "proposed"));
  put(
    root,
    KNOWLEDGE_EXPORTED,
    jsonl([
      { fingerprint: "f1", exportedOn: "2026-10-26", via: "sync" },
      { fingerprint: "f2", exportedOn: "2026-10-26" }, // a manual export is not "sent"
    ]),
  );
  put(root, WITHHELD, jsonl([{ fingerprint: "f3", reason: "leak", at: "t" }]));
  put(root, STAGE_STATS, JSON.stringify({ cap: 2, duplicate: 1 }));
  put(
    root,
    MARKS,
    jsonl([
      { mark: "used", id: "fk-a" },
      { mark: "used", id: "fk-a" },
      { mark: "wrong", id: "fk-a", ev: "feature:f-1", reason: "r" },
      { mark: "confirms", fingerprint: "f9" },
      { mark: "moved", id: "L-20261026-000004" },
    ]),
  );
  return root;
}

const z = { applied: 0, sent: 0, withheld: 0, "local-only": 0, "rolled-back": 0 };

test("counts per role, proof class, flag, drop reason and marked record match the fixture files", () => {
  const k = agentLessonCounts(fixture());
  assert.deepEqual(k.byRole.jen, { ...z, applied: 2, sent: 1 });
  assert.deepEqual(k.byRole.engineering, { ...z, applied: 1, withheld: 1, "local-only": 1 });
  assert.deepEqual(k.byRole.civi, { ...z, "rolled-back": 1 });
  assert.deepEqual(k.byProof.proven, { ...z, applied: 1, sent: 1 });
  assert.deepEqual(k.byProof.unproven, {
    ...z,
    applied: 2,
    withheld: 1,
    "local-only": 1,
    "rolled-back": 1,
  });
  assert.equal(k.byFlag["tuned-value"].applied, 1);
  assert.deepEqual(k.dropped, { cap: 2, duplicate: 1 });
  assert.deepEqual(k.marks["fk-a"], { used: 2, wrong: 1, confirms: 0, moved: 0 });
  assert.deepEqual(k.marks.f9, { used: 0, wrong: 0, confirms: 1, moved: 0 });
  assert.equal(k.marks["L-20261026-000004"].moved, 1);
  const text = renderAgentLessons(fixture());
  assert.match(text, /nothing here is sent/);
  assert.match(text, /cap: 2/);
  assert.doesNotMatch(text, /ADVISORY|accepted|declined|expired/);
});

test("no acceptance advisory is exported any more", () => {
  for (const k of ["agentAcceptanceAdvisory", "AGENT_ACCEPT_WINDOW", "AGENT_ACCEPT_FLOOR"])
    assert.equal(k in report, false, k);
});
