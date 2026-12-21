// The send path does not take an outbox row on its word: a row leaves only when the hook writer
// (appendOnce) recorded its hash in the provenance ledger AND it matches an applied, sendable local
// lesson. A hand-forged candidate + envelope pair (the guard-bypass case) is withheld and logged.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KNOWLEDGE_OUTBOX, KNOWLEDGE_PROVENANCE } from "../field-knowledge.mjs";
import { readCandidates, writeCandidate } from "../lesson-events.mjs";
import { NEUTRAL, staged } from "./agent-lesson.fixtures.test.mjs";
import { buildEnvelope, buildRecord } from "./field-knowledge-nomination.mjs";
import { readOutboxRows } from "./knowledge-outbox.mjs";
import { provenanceSet, rowHash } from "./knowledge-provenance.mjs";
import { collectEntries } from "./telemetry-streams.mjs";

const CLAIM =
  "Batch draw calls for static props, because per-prop draws dominate frame time on phones.";

/** Forge what a guard-bypassing agent could write by hand: a matching candidate and envelope. */
function forge(root) {
  const env = readOutboxRows(root)[0];
  const r = env.record;
  const { agent, scope, engine, kind, evidence } = r;
  const record = buildRecord({ agent, scope, engine, kind, claim: CLAIM, evidence });
  const forged = buildEnvelope(record, env.meta);
  const c = readCandidates(root)[0];
  writeCandidate(root, {
    ...c,
    id: "L-20261026-fa4ed0",
    lesson: CLAIM,
    fingerprint: record.fingerprint,
  });
  appendFileSync(join(root, KNOWLEDGE_OUTBOX), `${JSON.stringify(forged)}\n`);
  return { env, forged };
}

test("the hook writer records every outbox row's hash in the provenance ledger", async () => {
  const root = await staged(`lesson: [method universal] ${NEUTRAL}`);
  const [env] = readOutboxRows(root);
  assert.ok(provenanceSet(root).has(rowHash(env)));
  const ledger = readFileSync(join(root, KNOWLEDGE_PROVENANCE), "utf8");
  assert.ok(!ledger.includes(NEUTRAL.slice(0, 20)), "the ledger holds hashes, never claim text");
});

test("a hand-forged candidate + envelope pair is withheld for missing provenance; the real row leaves", async () => {
  const root = await staged(`lesson: [method universal] ${NEUTRAL}`);
  const { env, forged } = forge(root);
  const { entries, withheld } = collectEntries(root, { projectId: "pid" });
  const sent = entries.filter((e) => e.stream === "knowledge").map((e) => e.rec.record.claim);
  assert.deepEqual(sent, [env.record.claim]);
  assert.equal(withheld.length, 1);
  assert.equal(withheld[0].fingerprint, forged.record.fingerprint);
  assert.match(withheld[0].reason, /no hook provenance/);
});

test("a hook-written row edited in place loses its provenance and stays home", async () => {
  const root = await staged(`lesson: [method universal] ${NEUTRAL}`);
  const [env] = readOutboxRows(root);
  const edited = { ...env, meta: { ...env.meta, nominatedOn: "2026-01-01" } };
  const p = join(root, KNOWLEDGE_OUTBOX);
  appendFileSync(p, ""); // keep the file; rewrite below
  const { writeFileSync } = await import("node:fs");
  writeFileSync(p, `${JSON.stringify(edited)}\n`);
  const { entries, withheld } = collectEntries(root, { projectId: "pid" });
  assert.equal(entries.filter((e) => e.stream === "knowledge").length, 0);
  assert.match(withheld[0].reason, /no hook provenance/);
});
