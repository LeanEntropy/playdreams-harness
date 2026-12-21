// THE SWEEP — the second (and last) writer of agent rows into the knowledge outbox. It runs at the
// start of every telemetry sync and first calls the automatic apply (lesson-offer.mjs applyStaged),
// so a crash between a lesson's log write and its outbox write is finished there even when no Stop
// follows. It then nominates only a candidate that meets all of these:
//   kind "agent-lesson" or "agent-finding", status "applied" (never rolled-back), kb.sendable true;
//   no outbox line exists for its fingerprint.
// /learn, manual, legacy and promote-route candidates have another kind and are never swept. A
// refusal is `withheld` (kb.sendable false, reason recorded), the same as at apply. Never throws.
import nodeFs from "node:fs";
import { writeCandidate } from "../lesson-events.mjs";
import { nominateCandidate } from "./agent-lesson-outbound.mjs";
import { AGENT_KINDS, agentCandidates, append, WITHHELD } from "./agent-lesson-store.mjs";
import { readOutbox } from "./knowledge-outbox.mjs";

/** The candidates the sweep would nominate (pure read). */
export function sweepable(root, { fsLike = nodeFs } = {}) {
  const inOutbox = new Set(readOutbox(root, fsLike).map((e) => e.record?.fingerprint));
  return agentCandidates(root, { fsLike }).filter(
    (c) =>
      AGENT_KINDS.includes(c.kind) &&
      c.status === "applied" &&
      c.kb?.sendable === true &&
      !inOutbox.has(c.fingerprint),
  );
}

/**
 * Apply what is staged, then nominate every sweepable candidate. Returns `{ applied, nominated,
 * withheld }`. `apply` is injectable for tests.
 */
export async function sweepKnowledge(
  root,
  { fsLike = nodeFs, now = () => new Date().toISOString(), apply = null } = {},
) {
  const out = { applied: 0, nominated: 0, withheld: 0 };
  try {
    const run =
      apply ?? (async () => (await import("../lesson-offer.mjs")).applyStaged(root, { now }));
    out.applied = (await run()).filter((r) => r.result !== "failed").length;
  } catch {
    /* the apply is retried at the next sync */
  }
  let list = [];
  try {
    list = sweepable(root, { fsLike });
  } catch {
    return out;
  }
  for (const c of list) {
    const r = await nominateCandidate(root, c, { now });
    if (r.ok) {
      out.nominated += r.appended ? 1 : 0;
      continue;
    }
    try {
      writeCandidate(root, { ...c, kb: { ...c.kb, sendable: false } }, { fsLike });
      append(root, WITHHELD, { fingerprint: c.fingerprint, reason: r.reason, at: now() }, fsLike);
    } catch {
      /* the next sync retries */
    }
    out.withheld++;
  }
  return out;
}
