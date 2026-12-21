// OUTBOX PROVENANCE — the send path does not take an outbox row on its word. The one hook writer
// (knowledge-outbox.mjs appendOnce, reached from the automatic apply at Stop and the proof-upgrade
// writer) records sha256 of every row it appends, under the outbox lock, in a sibling ledger. The
// `knowledge` stream (telemetry-knowledge.mjs) sends a row only when its hash is in that ledger AND
// it matches an applied, sendable local agent lesson; anything else is withheld and logged in
// withheld.jsonl with "no hook provenance".
//
// RESIDUAL RISK, stated plainly: this is not cryptography. The realistic adversary is an over-eager
// agent with shell access on the same machine, and any key on the box is readable by it, so a
// signature would be theatre. The ledger raises the bar from "append one line to the outbox" (which
// the spelling-based guard cannot stop when the path is assembled from fragments) to "forge a
// candidate, an envelope AND a matching hash line, while evading the guard on two files" — a
// deliberate act, not an accident. What still stops a determined forger is downstream: every row
// that leaves is re-checked by the collector and reviewed by the harness owner before anything
// reaches the shared KB (the maintainer guide's "Agent lessons: trust model").
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { KNOWLEDGE_PROVENANCE } from "../field-knowledge.mjs";
import { readJsonl } from "../lesson-events.mjs";

/** sha256 of a row's canonical serialization (exactly the bytes the writer appends, minus "\n"). */
export const rowHash = (row) => createHash("sha256").update(JSON.stringify(row)).digest("hex");

/** Record one appended row. Called by the hook writer only, inside the outbox lock. */
export function recordProvenance(
  root,
  row,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  const p = join(root, KNOWLEDGE_PROVENANCE);
  fsLike.mkdirSync(dirname(p), { recursive: true });
  fsLike.appendFileSync(p, `${JSON.stringify({ hash: rowHash(row), at: now() })}\n`);
}

/** Every recorded row hash. Never throws (a missing ledger is an empty set: nothing proven). */
export function provenanceSet(root, { fsLike = nodeFs } = {}) {
  const out = new Set();
  for (const r of readJsonl(join(root, KNOWLEDGE_PROVENANCE), fsLike))
    if (typeof r?.hash === "string") out.add(r.hash);
  return out;
}
