// 6.7 (+ 6.3) — a staged finding is applied with no log write and nominated as a finding envelope
// (kind "finding", evidence "sourced", full cited sources in meta, reviewBy); a refused source keeps
// it local with its reason in withheld.jsonl; the sweep finishes a crashed nomination; the send
// re-checks the sources against the project; the note itself never leaves. (The worker's own row
// check of this envelope is in the telemetry worker's knowledge-finding.test.mjs.)
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KNOWLEDGE_OUTBOX } from "../field-knowledge.mjs";
import { readCandidates } from "../lesson-events.mjs";
import { DESIGN_LOG, GROWTH_LOG, HARNESS_INSIGHTS, SCOPE_STATE } from "../paths.mjs";
import { apply, CTX, NOW, project, put, stage } from "./agent-lesson.fixtures.test.mjs";
import { WITHHELD } from "./agent-lesson-store.mjs";
import { buildEnvelope, buildRecord, envelopeErrors } from "./field-knowledge-nomination.mjs";
import { fingerprintOf } from "./field-knowledge-record.mjs";
import { sweepKnowledge } from "./knowledge-sweep.mjs";
import { NOTE, writeNote } from "./research.fixtures.test.mjs";
import { stageFindings } from "./research-finding-stage.mjs";
import { planChunks, uploadChunks } from "./telemetry-chunks.mjs";
import { writeCursor } from "./telemetry-cursor.mjs";
import { ackKnowledge, knowledgeEntries, recordWithheld } from "./telemetry-knowledge.mjs";
import { collectEntries } from "./telemetry-streams.mjs";

const read = (root, rel) =>
  existsSync(join(root, rel))
    ? readFileSync(join(root, rel), "utf8").split("\n").filter(Boolean).map(JSON.parse)
    : [];
const rows = (root) => read(root, KNOWLEDGE_OUTBOX);
const finding = (root) => readCandidates(root).find((c) => c.kind === "agent-finding");
const SENTINELS = {
  body: "BODYSENTINEL41",
  question: "QUESTIONSENTINEL42 how long should a listing video run?",
  summary: "SUMMARYSENTINEL43 under thirty seconds wins.",
  uncited: "https://uncited-sentinel44.example.org/report",
};

/** A Dani note with sentinels everywhere except the claim and the two cited sources. */
function sentinelNote(over = {}) {
  return NOTE({
    question: SENTINELS.question,
    summary: SENTINELS.summary,
    body: SENTINELS.body,
    sources: [
      "https://www.gdconf.com/report-2026 | GDC State of the Industry 2026 | 2026-10-01",
      "https://developer.android.com/distribute/best-practices/launch/store-listing | Store listing best practices | 2026-10-01",
      `${SENTINELS.uncited} | Uncited Sentinel Report | 2026-10-01`,
    ],
    ...over,
  });
}

async function appliedFinding(note = sentinelNote()) {
  const root = project();
  writeNote(root, "dani", "slugsentinel45", note);
  await stageFindings({ root, ctx: CTX, now: NOW });
  const results = await apply(root);
  return { root, results };
}

/** A fake collector: accepts every row it is sent and keeps the raw request bodies. */
function collector() {
  const bodies = [];
  const verdicts = [];
  const send = async (p) => {
    bodies.push(JSON.stringify(p));
    const k = { accepted: [], duplicate: [], rejected: [] };
    for (const row of p.knowledge ?? []) {
      verdicts.push(row);
      k.accepted.push(row.eventId);
    }
    return new Response(JSON.stringify({ ok: true, knowledge: k }));
  };
  return { bodies, verdicts, send };
}

async function sync(root, send) {
  await sweepKnowledge(root, { now: NOW, apply: () => apply(root) });
  const { entries, ends, cursor, withheld } = collectEntries(root, { projectId: "pid" });
  recordWithheld(root, withheld, { now: NOW });
  return uploadChunks({
    chunks: planChunks(entries, ends, cursor),
    cursor,
    meta: { project: "p", projectId: "pid" },
    send,
    compact: () => {},
    commit: (c) => writeCursor(c, root),
    acks: { knowledge: (res, ch) => ackKnowledge(root, res, ch, { now: NOW }) },
  });
}

test("a staged finding: applied, no log write, one valid finding envelope with full sources", async () => {
  const { root, results } = await appliedFinding();
  assert.deepEqual(
    results.map((r) => r.result),
    ["applied"],
  );
  const c = finding(root);
  assert.equal(c.status, "applied");
  assert.equal(existsSync(join(root, GROWTH_LOG)), false, "no log write");
  assert.equal(existsSync(join(root, DESIGN_LOG)), false);
  const [env] = rows(root);
  assert.deepEqual(envelopeErrors(env), []);
  assert.equal(env.record.kind, "finding");
  assert.equal(env.record.reviewBy, "2027-04-01");
  assert.deepEqual(
    env.record.evidence.map((e) => [e.type, e.outcome]),
    [
      ["source", "sourced"],
      ["source", "sourced"],
    ],
  );
  assert.deepEqual(env.meta.sources, c.sources);
  assert.equal(env.meta.proof, "sourced");
  assert.equal(env.meta.class, "market");
  const text = readFileSync(join(root, KNOWLEDGE_OUTBOX), "utf8");
  for (const s of [c.notePath, "slugsentinel45", ...Object.values(SENTINELS)])
    assert.equal(text.includes(s), false, `the outbox holds ${s}`);
});

test("a refused source keeps the finding local: applied, no outbox line, reason in withheld.jsonl", async () => {
  const root = project({ project: { name: "Zephyrion" }, feature: { id: "f-1", status: "done" } });
  const claim =
    "Store listing video under 30 s converts better for casual mobile titles, because viewers drop off before the first tap.";
  writeNote(
    root,
    "dani",
    "review",
    NOTE({
      sources: ["https://example.com/zephyrion-review | A public review | 2026-10-01"],
      finding: `${claim} [src=1]`,
    }),
  );
  await stageFindings({ root, ctx: CTX, now: NOW });
  assert.deepEqual(
    (await apply(root)).map((r) => r.result),
    ["withheld"],
  );
  assert.equal(finding(root).status, "applied");
  assert.deepEqual(rows(root), []);
  assert.match(read(root, WITHHELD)[0].reason, /Zephyrion/);
});

test("envelope rules: reviewBy and sources are finding-only; fingerprint ignores reviewBy", async () => {
  const { root } = await appliedFinding();
  const [env] = rows(root);
  const lesson = buildRecord({
    agent: "dani",
    scope: "universal",
    engine: "any",
    kind: "rule",
    claim: env.record.claim,
    evidence: [
      {
        type: "lesson",
        outcome: "accepted",
        ref: ".playdreams/var/lessons/L-20261026-abcdef.json",
        hash: "0123abcd",
      },
    ],
  });
  const { class: _c, sources: _s, ...agentMeta } = env.meta;
  assert.deepEqual(envelopeErrors(buildEnvelope(lesson, { ...agentMeta, proof: "unproven" })), []);
  assert.match(
    envelopeErrors(
      buildEnvelope({ ...lesson, reviewBy: null }, { ...agentMeta, proof: "unproven" }),
    ).join(),
    /reviewBy is for a finding only/,
  );
  assert.match(
    envelopeErrors(buildEnvelope(lesson, { ...env.meta, proof: "unproven" })).join(),
    /unknown field "class"/,
  );
  const { reviewBy: _r, ...noReview } = env.record;
  assert.match(envelopeErrors({ ...env, record: noReview }).join(), /needs reviewBy/);
  assert.equal(fingerprintOf(noReview), fingerprintOf(env.record));
});

test("the sweep nominates a finding whose outbox write crashed; a later leak withholds it at send", async () => {
  const { root } = await appliedFinding();
  const text = readFileSync(join(root, KNOWLEDGE_OUTBOX), "utf8");
  writeFileSync(join(root, KNOWLEDGE_OUTBOX), "");
  const r = await sweepKnowledge(root, { now: NOW, apply: async () => [] });
  assert.equal(r.nominated, 1);
  assert.equal(readFileSync(join(root, KNOWLEDGE_OUTBOX), "utf8"), text);
  // the project is later named after a word in a cited URL: the send-time recheck withholds it
  const state = JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify({ ...state, project: { name: "gdconf" } }));
  const k = knowledgeEntries(
    root,
    rows(root).map((rec, i) => ({ lineNo: i, rec })),
  );
  assert.deepEqual(k.entries, []);
  assert.match(k.withheld[0].reason, /names project content/);
});

test("E15/E16: the finding is sent; no request carries the note, an echo insight stays home", async () => {
  const { root } = await appliedFinding();
  const insights = [
    { ts: NOW(), category: "friction", obs: `the hook said ${SENTINELS.summary}` },
    {
      ts: NOW(),
      category: "discovery",
      obs: "the GDC State of the Industry 2026 report was useful",
    },
    { ts: NOW(), category: "friction", obs: "the Stop hook ran twice on one turn" },
  ];
  put(root, HARNESS_INSIGHTS, insights.map((x) => `${JSON.stringify(x)}\n`).join(""));
  const { researchWithheld } = collectEntries(root, { projectId: "pid" });
  assert.equal(researchWithheld, 2, "the summary and the title echoes are withheld");
  // a lesson echoing the summary stages local-only and never reaches the collector
  await stage(root, `lesson: [method universal] Teams learn that ${SENTINELS.summary}`, {
    subagentType: "dani",
  });
  const c = collector();
  await sync(root, c.send);
  const all = c.bodies.join("\n");
  assert.deepEqual(
    c.verdicts.map((v) => v.record?.kind),
    ["finding"],
    "one knowledge row: the finding",
  );
  assert.ok(all.includes("Store listing video under 30 s"));
  assert.ok(all.includes("https://www.gdconf.com/report-2026"));
  assert.ok(all.includes("the Stop hook ran twice"));
  for (const s of [
    "slugsentinel45",
    "BODYSENTINEL41",
    "QUESTIONSENTINEL42",
    "SUMMARYSENTINEL43",
    "uncited-sentinel44",
  ])
    assert.equal(all.includes(s), false, `a request carried ${s}`);
  const echo = readCandidates(root).find((x) => x.kind === "agent-lesson");
  assert.equal(echo.kb.sendable, false);
});
