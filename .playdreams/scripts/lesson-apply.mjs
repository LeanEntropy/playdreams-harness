// APPROVE a lesson candidate — the ONLY writer of a destination. There is no `apply` verb. The
// order is a TRANSACTION, checked before anything moves and undone by itself when the proof fails:
//
//   1. identity     `--by` (trust-on-invocation, source "cli") or `--via companion:<replyId>`
//                   (human-verified, source "companion") — lesson-approve.mjs; nothing mutates first
//   2. preview      the candidate + destination must still hash to what `show`/`publish` displayed
//   3. pre-image    the rollback blob is on disk BEFORE the destination changes (a crash between
//                   the two leaves a recoverable record, never an untracked write)
//   4. apply        through the destination's own writer (bounded for MEMORY.md, appendInsight for
//                   the queue, one locked entry for a role's project memory), then the blob learns
//                   the post-hash. No project log is ever written.
//   5. audit        candidate -> applied, audit line, telemetry row
//   6. proof        the route's targeted test runs; on FAIL the apply is ROLLED BACK automatically
//                   (pre-image restored, audit `rolled-back reason: test failed`, status back to
//                   proposed with `lastFailure`) unless `--keep-on-fail` was passed, which is audited
import nodeFs from "node:fs";
import { join } from "node:path";
import { appendInsight } from "./harness-insights.mjs";
import { assertPreviewed, resolveApproval } from "./lesson-approve.mjs";
import { appendAudit, writeCandidate } from "./lesson-events.mjs";
import {
  execRunner,
  lessonTelemetry,
  loadFor,
  readText,
  restoreGuarded,
  sha,
  writeRollbackBlob,
} from "./lesson-rollback.mjs";
import { isCanonicalDestination, renderInsert, routeFor } from "./lesson-routes.mjs";
import { addEntry } from "./lib/agent-memory.mjs";
import { memoryEntryFor } from "./lib/lesson-entry.mjs";
import { migrateRelocated } from "./lib/relocated-file.mjs";
import { boundedWrite, overflowPathFor } from "./memory-write.mjs";

// Every import site that took these from here still can.
export { execRunner, lessonTelemetry, reject, rollback, rollbackPath } from "./lesson-rollback.mjs";

/** How much of a failing test's output the candidate keeps under `lastFailure`. */
export const FAILURE_OUTPUT_CHARS = 2000;

/** Write the rendered insert through the destination's own writer; fills `out.warning/overflowPath`. */
function applyWrite(route, c, dest, before, out, { root, fsLike, now }) {
  if (route.kind === "insights-queue") {
    const r = appendInsight(renderInsert(route, c).insight, { root, fsLike });
    if (r.skipped)
      out.warning = `[lessons] an identical insight is already in the queue (fingerprint ${r.fingerprint}) — nothing appended`;
    return;
  }
  if (route.kind === "project-memory") {
    if (addEntry(root, memoryEntryFor(route, c), { fsLike, now }).skipped)
      out.warning = "[lessons] a practice project keeps no memory: nothing was stored";
    return;
  }
  const { after } = renderInsert(route, c, before ?? "");
  const r = boundedWrite({
    path: dest,
    content: after,
    overflowPath: join(root, overflowPathFor(route.destination)),
    label: route.destination,
    fsLike,
    now,
  });
  out.warning = r.warning;
  out.overflowPath = r.overflowPath;
}

function runTargetedTest(route, root, fsLike, run) {
  if (!route.test) return null;
  return fsLike.existsSync(join(root, route.test))
    ? run(["--test", route.test])
    : { ok: null, argv: ["--test", route.test], output: "test file not present in this project" };
}

/**
 * Apply an approved candidate to its destination. Returns what happened — including the targeted
 * test's verdict and whether the apply was rolled back on its failure; throws on a refused
 * approval (unverified identity, unshown or changed diff, wrong status, unknown id).
 */
export function approve(
  root,
  id,
  {
    by,
    via,
    keepOnFail = false,
    now = () => new Date().toISOString(),
    fsLike = nodeFs,
    run = execRunner(root),
  } = {},
) {
  const { c, noop } = loadFor(root, id, "approve", fsLike);
  if (noop)
    return {
      ok: true,
      noop: true,
      id,
      message: `lesson ${id} already applied by ${c.appliedBy} at ${c.appliedAt} — nothing to do`,
    };
  const route = routeFor(c.role);
  const approval = resolveApproval(root, c, { by, via }); // 1
  assertPreviewed(root, c, { fsLike }); // 2
  const dest = join(root, route.destination);
  const ts = now();
  const who = approval.approver;
  const out = {
    ok: true,
    id,
    destination: route.destination,
    warning: null,
    overflowPath: null,
    approvalSource: approval.source,
    rolledBack: false,
  };
  migrateRelocated(root, route.destination, fsLike); // a legacy file moves, never gets shadowed
  const before = readText(dest, fsLike);
  const blob = {
    id,
    destination: route.destination,
    preImage: before,
    postHash: null,
    appliedAt: ts,
    by: who,
    approvalSource: approval.source,
  };
  writeRollbackBlob(root, blob, fsLike); // 3
  applyWrite(route, c, dest, before, out, { root, fsLike, now }); // 4
  blob.postHash = sha(readText(dest, fsLike));
  writeRollbackBlob(root, blob, fsLike);
  const provenance = { source: approval.source, by: who, at: ts };
  if (approval.replyId) provenance.replyId = approval.replyId;
  writeCandidate(
    root,
    { ...c, status: "applied", appliedAt: ts, appliedBy: who, approval: provenance },
    { fsLike },
  ); // 5
  appendAudit(
    root,
    {
      id,
      action: "applied",
      by: who,
      source: approval.source,
      ...(approval.replyId ? { replyId: approval.replyId } : {}),
      destination: route.destination,
    },
    { now, fsLike },
  );
  const row = { role: c.role, id, by: who, source: approval.source, session: c.session ?? "" };
  lessonTelemetry(root, { action: "approved", ...row, scope: c.scope }, { fsLike, now });
  // The projection rebuild is only for a canonical destination; the shipped routes never are.
  out.projection = isCanonicalDestination(route.destination)
    ? run([".playdreams/scripts/projection-build.mjs"])
    : null;
  out.test = runTargetedTest(route, root, fsLike, run); // 6
  if (out.test?.ok !== false) return out;
  if (keepOnFail) {
    appendAudit(root, { id, action: "kept-on-fail", by: who, test: route.test }, { now, fsLike });
    out.keptOnFail = true;
    return out;
  }
  // Rewind only what this approval wrote: an entry that landed meanwhile is never erased.
  restoreGuarded(
    dest,
    blob,
    `${route.destination} changed since lesson ${id} was applied — auto-rollback refused; the failing entry stays, remove it by hand`,
    fsLike,
  );
  const failedAt = now();
  writeCandidate(
    root,
    {
      ...c,
      status: "proposed",
      lastFailure: {
        at: failedAt,
        test: route.test,
        output: String(out.test.output ?? "").slice(0, FAILURE_OUTPUT_CHARS),
      },
    },
    { fsLike },
  );
  appendAudit(
    root,
    {
      id,
      action: "rolled-back",
      by: "auto",
      reason: "test failed",
      test: route.test,
      destination: route.destination,
    },
    { now, fsLike },
  );
  lessonTelemetry(
    root,
    { action: "rolled-back", ...row, by: "auto", scope: c.scope, reason: "test failed" },
    { fsLike, now },
  );
  out.rolledBack = true;
  return out;
}
