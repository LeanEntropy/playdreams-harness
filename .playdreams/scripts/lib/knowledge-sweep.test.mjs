// 2.3 — the sweep: it applies what is staged, then nominates an applied, sendable agent lesson with
// no outbox line; never a rolled-back, local-only, /learn or promote-route candidate.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KNOWLEDGE_OUTBOX } from "../field-knowledge.mjs";
import { readCandidates, writeCandidate } from "../lesson-events.mjs";
import { NEUTRAL, NOW, project, stage, staged } from "./agent-lesson.fixtures.test.mjs";
import { readOutboxRows } from "./knowledge-outbox.mjs";
import { sweepable, sweepKnowledge } from "./knowledge-sweep.mjs";

const noApply = async () => [];
const outboxLen = (root) => readOutboxRows(root).length;

async function appliedWithoutOutbox() {
  const root = await staged();
  rmSync(join(root, KNOWLEDGE_OUTBOX)); // the crash: log written, outbox line lost
  const [c] = readCandidates(root);
  assert.equal(c.status, "applied");
  assert.equal(c.kb.sendable, true);
  return { root, c };
}

test("an applied sendable lesson with no outbox line gets one; twice is still one", async () => {
  const { root } = await appliedWithoutOutbox();
  const r = await sweepKnowledge(root, { now: NOW, apply: noApply });
  assert.equal(r.nominated, 1);
  assert.equal(outboxLen(root), 1);
  await sweepKnowledge(root, { now: NOW, apply: noApply });
  assert.equal(outboxLen(root), 1);
});

test("a proposed candidate is applied and nominated in the same sweep (no Stop needed)", async () => {
  const root = project();
  await stage(root, `lesson: [method universal] ${NEUTRAL}`);
  await sweepKnowledge(root, { now: NOW });
  await sweepKnowledge(root, { now: NOW });
  assert.equal(readCandidates(root)[0].status, "applied");
  assert.equal(outboxLen(root), 1);
});

test("local-only or rolled-back → nothing", async () => {
  const a = await appliedWithoutOutbox();
  writeCandidate(a.root, { ...a.c, kb: { ...a.c.kb, sendable: false } });
  assert.deepEqual(sweepable(a.root), []);
  await sweepKnowledge(a.root, { now: NOW });
  assert.equal(outboxLen(a.root), 0);

  const b = await appliedWithoutOutbox();
  writeCandidate(b.root, { ...b.c, status: "rolled-back" });
  await sweepKnowledge(b.root, { now: NOW });
  assert.equal(outboxLen(b.root), 0);
});

test("a /learn or promote-route candidate is never swept, applied or not", async () => {
  const { root, c } = await appliedWithoutOutbox();
  rmSync(join(root, ".playdreams/var/lessons", `${c.id}.json`));
  for (const kind of ["session", "promote"])
    writeCandidate(root, { ...c, id: `L-20261026-0000${kind === "session" ? "aa" : "bb"}`, kind });
  assert.deepEqual(sweepable(root), []);
  await sweepKnowledge(root, { now: NOW });
  assert.equal(outboxLen(root), 0);
});
