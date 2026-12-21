// THE AUTOMATIC APPLY for agent lessons — the only writer that moves an agent candidate past
// `proposed`. Nobody in the project is asked: the owner's review in harness-dev is the only human
// gate, and it guards the shared base KB, not the project's own log. The Stop hook
// (agent-lesson-hooks.mjs onStop) and the telemetry sweep (knowledge-sweep.mjs) call applyStaged.
//
// Per candidate, in order, each step checking its own end state first (so a rerun after a crash at
// any point reaches the same end state — one log entry, at most one outbox line):
//   1. local apply: approve() via "auto" writes the owner's log entry (rollback blob + the route's
//      test as for any lesson) and sets `applied`. A log that already holds this lesson's
//      `Source: lesson <id>` entry only gets the status set. A failed approve leaves the item
//      `proposed` with lastFailure; the next Stop or sync retries it.
//   2. for `kb.sendable: true`: nominate() under the outbox lock (it rechecks the fingerprint).
//   3. a refusal or scanner error is `withheld`: kb.sendable becomes false, the reason goes to
//      withheld.jsonl, the local write stands.
//   reconcileOne (knowledge-return.mjs, Wave R4) runs between 1 and 2: a lesson whose shared
//   record or refusal already arrived with an update is mapped at once (replay shows it once) and
//   is never sent (kb.sendable false, "decided by the owner").
// A failed apply (its route test failed) is retried only after RETRY_AFTER_MS, so a Civi lesson
// whose test keeps failing does not re-run that test at every Stop.
// Owner rule: the project that found a lesson keeps it in its own local KB at once, with no approval;
// only the shared base KB waits for the owner. Step 1 therefore always runs. Never throws to its
// caller.
import nodeFs from "node:fs";
import { join } from "node:path";
import { approve, execRunner } from "./lesson-apply.mjs";
import { recordPreview } from "./lesson-approve.mjs";
import { candidatePath, readCandidate, writeCandidate } from "./lesson-events.mjs";
import { nominateCandidate } from "./lib/agent-lesson-outbound.mjs";
import {
  AGENT_KINDS,
  agentCandidates,
  append,
  FINDING_KIND,
  WITHHELD,
} from "./lib/agent-lesson-store.mjs";
import { readOutbox } from "./lib/knowledge-outbox.mjs";
import { DECIDED, reconcileOne } from "./lib/knowledge-return.mjs";
import { withLock } from "./lib/memory-lock.mjs";

const inOutbox = (root, fp, fsLike) =>
  readOutbox(root, fsLike).some((e) => e.record?.fingerprint === fp);

export const RETRY_AFTER_MS = 24 * 3600_000;

/** True when a failed apply may run again (no failure, or the last one is RETRY_AFTER_MS old). */
export const retryDue = (c, nowIso) =>
  !c?.lastFailure?.at || Date.parse(nowIso) - Date.parse(c.lastFailure.at) >= RETRY_AFTER_MS;

/** True when this candidate still has an apply step to run. */
export function needsApply(
  root,
  c,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  if (!AGENT_KINDS.includes(c?.kind)) return false;
  if (c.status === "proposed") return retryDue(c, now());
  return (
    c.status === "applied" && c.kb?.sendable === true && !inOutbox(root, c.fingerprint, fsLike)
  );
}

/** Step 1 under the candidate lock. Returns the candidate as it now stands, or a failure. */
function applyLocal(root, id, { now, fsLike, run }) {
  const { value } = withLock(
    candidatePath(root, id),
    () => {
      const c = readCandidate(root, id, { fsLike });
      if (!c || !AGENT_KINDS.includes(c.kind))
        return { result: "skipped", reason: "no agent lesson" };
      if (c.status !== "proposed") return { c };
      // A finding writes no log entry: its research note is already the project's record.
      if (c.kind === FINDING_KIND) {
        const next = { ...c, status: "applied", appliedAt: now(), appliedBy: "auto" };
        writeCandidate(root, next, { fsLike });
        return { c: next };
      }
      let log = "";
      try {
        log = fsLike.readFileSync(join(root, c.destination), "utf8");
      } catch {
        /* no log yet */
      }
      if (log.includes(`Source: lesson ${c.id},`)) {
        // Crash between the log write and the status write: never write the entry twice.
        const next = { ...c, status: "applied", appliedAt: now(), appliedBy: "auto" };
        writeCandidate(root, next, { fsLike });
        return { c: next };
      }
      recordPreview(root, c.id, { fsLike, now });
      approve(root, c.id, { via: "auto", now, fsLike, run });
      const after = readCandidate(root, c.id, { fsLike });
      if (after?.status !== "applied")
        return { result: "failed", reason: "the apply was rolled back (its test failed)" };
      return { c: after };
    },
    { fsLike, exclusive: true },
  );
  return value;
}

/** Steps 2-3 for one applied candidate. */
async function share(root, c, { now, fsLike }) {
  // A lesson or finding a check kept local at staging (project content, a key-like run, a refused
  // source) records why, once, at its apply (plan 1.1(c)).
  if (c.kb?.sendable !== true && c.kb?.reasons?.length) {
    const reason = c.kb.reasons.join("; ").slice(0, 300);
    append(root, WITHHELD, { fingerprint: c.fingerprint, reason, at: now() }, fsLike);
    return { result: "withheld", reason };
  }
  if (c.kb?.sendable !== true || inOutbox(root, c.fingerprint, fsLike))
    return { result: "applied" };
  const r = await nominateCandidate(root, c, { now });
  if (r.ok) return { result: "applied", sent: true };
  const cur = readCandidate(root, c.id, { fsLike }) ?? c;
  writeCandidate(root, { ...cur, kb: { ...cur.kb, sendable: false } }, { fsLike });
  append(root, WITHHELD, { fingerprint: c.fingerprint, reason: r.reason, at: now() }, fsLike);
  return { result: "withheld", reason: r.reason };
}

/**
 * Apply every staged or half-applied agent lesson. Returns `[{ id, result, reason? }]`
 * (result: applied | withheld | failed | skipped). Never throws.
 */
export async function applyStaged(
  root,
  { now = () => new Date().toISOString(), fsLike = nodeFs, run = execRunner(root) } = {},
) {
  const out = [];
  let list = [];
  try {
    list = agentCandidates(root, { fsLike }).filter((c) => needsApply(root, c, { fsLike, now }));
  } catch {
    return out;
  }
  for (const { id } of list) {
    try {
      const v = applyLocal(root, id, { now, fsLike, run });
      if (!v.c) {
        out.push({ id, ...v });
        continue;
      }
      const shared = reconcileOne(root, id, { fsLike });
      const cur = readCandidate(root, id, { fsLike }) ?? v.c;
      if (DECIDED.includes(shared?.state)) {
        if (cur.kb?.sendable === true) {
          const kb = { ...cur.kb, sendable: false, reasons: ["decided by the owner"] };
          writeCandidate(root, { ...cur, kb }, { fsLike });
        }
        out.push({ id, result: "applied", shared: shared.state });
        continue;
      }
      out.push({ id, ...(await share(root, cur, { now, fsLike })) });
    } catch (e) {
      out.push({ id, result: "failed", reason: String(e?.message ?? e) });
    }
  }
  return out;
}
