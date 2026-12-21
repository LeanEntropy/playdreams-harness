// 2.4 — knowledge chunks within the row and byte caps through the real planChunks, and the strict
// collector-answer validator: the cursor moves over the contiguous prefix acknowledged or rejected,
// and a response that does not add up acknowledges nothing.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { NOW, project } from "./agent-lesson.fixtures.test.mjs";
import { WITHHELD } from "./agent-lesson-store.mjs";
import { planChunks, uploadChunks } from "./telemetry-chunks.mjs";
import {
  ackKnowledge,
  KNOWLEDGE_MAX_BYTES,
  KNOWLEDGE_MAX_ROWS,
  parseKnowledgeAck,
  rowBytes,
} from "./telemetry-knowledge.mjs";

const lines = (root, rel) =>
  existsSync(join(root, rel))
    ? readFileSync(join(root, rel), "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
    : [];

// 120 rows sized like the largest finding (300-char claim, five 500-char sources twice over).
const big = (i) => ({
  eventId: `k${i}`,
  kind: "field-knowledge-nomination",
  pad: "x".repeat(6400),
});
test("120 largest-size rows through the real planChunks: every chunk within 50 rows and 64 KB, all acked", async () => {
  const entries = Array.from({ length: 120 }, (_, i) => ({
    stream: "knowledge",
    lineNo: i,
    rec: big(i),
  }));
  const chunks = planChunks(entries, { knowledge: 120 }, { knowledge: 0 });
  for (const ch of chunks) {
    assert.ok(ch.entries.length <= KNOWLEDGE_MAX_ROWS);
    assert.ok(ch.entries.reduce((n, e) => n + rowBytes(e.rec), 0) <= KNOWLEDGE_MAX_BYTES);
  }
  const small = Array.from({ length: 120 }, (_, i) => ({
    stream: "knowledge",
    lineNo: i,
    rec: { eventId: `s${i}` },
  }));
  assert.deepEqual(
    planChunks(small, { knowledge: 120 }, { knowledge: 0 }).map((c) => c.entries.length),
    [50, 50, 20],
  );
  let cursor = { knowledge: 0 };
  const send = async (p) =>
    new Response(
      JSON.stringify({
        knowledge: { accepted: p.knowledge.map((r) => r.eventId), duplicate: [], rejected: [] },
      }),
    );
  const ack = async (res, ch) => {
    const ids = new Set((await res.json()).knowledge.accepted);
    return {
      advance: ch.entries.every((e) => ids.has(e.rec.eventId)) ? ch.advance.knowledge : null,
      acked: ids.size,
    };
  };
  const r = await uploadChunks({
    chunks,
    cursor,
    meta: {},
    send,
    compact: () => {},
    commit: (c) => {
      cursor = c;
    },
    acks: { knowledge: ack },
  });
  assert.equal(cursor.knowledge, 120);
  assert.equal(r.sent, 120);
});

const chunkOf = (n, from = 0) => ({
  stream: "knowledge",
  entries: Array.from({ length: n }, (_, i) => ({
    stream: "knowledge",
    lineNo: from + i * 2,
    rec: { eventId: `e${i}`, kind: "upgrade", fingerprint: `f${i}` },
  })),
  advance: { knowledge: 99 },
});
const respond = (k) =>
  new Response(JSON.stringify({ ok: true, ...(k === undefined ? {} : { knowledge: k }) }));

test("ack: accepted/duplicate acknowledge, rejected is withheld and passed, a gap stops the prefix", async () => {
  const root = project();
  const all = await ackKnowledge(
    root,
    respond({ accepted: ["e0", "e2"], duplicate: ["e1"], rejected: [] }),
    chunkOf(3),
    { now: NOW },
  );
  assert.equal(all.advance, 99);
  const rej = await ackKnowledge(
    root,
    respond({
      accepted: ["e0"],
      duplicate: [],
      rejected: [{ eventId: "e1", reason: "forged fingerprint" }],
    }),
    chunkOf(2),
    { now: NOW },
  );
  assert.equal(rej.advance, 99);
  assert.match(lines(root, WITHHELD)[0].reason, /rejected by the collector: forged fingerprint/);
  const gap = await ackKnowledge(
    root,
    respond({ accepted: ["e1", "e0"], duplicate: [], rejected: [] }),
    chunkOf(3),
    { now: NOW },
  );
  assert.equal(gap.advance, 4, "cursor stops at row 3's line");
  const reordered = await ackKnowledge(
    root,
    respond({ accepted: ["e0", "e1"], duplicate: [], rejected: [] }),
    chunkOf(3),
    { now: NOW },
  );
  assert.equal(reordered.advance, gap.advance);
});

test("ack: a response that does not add up acknowledges nothing", async () => {
  const root = project();
  const bad = [
    undefined, // an older worker: no knowledge field
    { accepted: ["zz"], duplicate: [], rejected: [] },
    { accepted: ["e0"], duplicate: ["e0"], rejected: [] },
    { accepted: ["e0", "e0"], duplicate: [], rejected: [] },
    { accepted: [], duplicate: [], rejected: [{ eventId: "e0" }] },
    { accepted: "e0", duplicate: [], rejected: [] },
  ];
  for (const k of bad)
    assert.equal((await ackKnowledge(root, respond(k), chunkOf(2), { now: NOW })).advance, null);
  assert.equal((await ackKnowledge(root, new Response("not json"), chunkOf(2))).advance, null);
  assert.equal(
    parseKnowledgeAck({ knowledge: { accepted: [], duplicate: [], rejected: [] } }, ["a"]).acked
      .size,
    0,
  );
});
