// APPROVE a lesson candidate — the ONLY writer of a destination. There is no `apply` verb. The
// order is a TRANSACTION, checked before anything moves and undone by itself when the proof fails:
//
//   1. identity     `--by` (trust-on-invocation, source "cli") or `--via companion:<replyId>`
//                   (human-verified, source "companion") — lesson-approve.mjs; nothing mutates first
//   2. preview      the candidate + destination must still hash to what `show`/`publish` displayed
//   3. pre-image    the rollback blob is on disk BEFORE the destination changes (a crash between
//                   the two leaves a recoverable record, never an untracked write)
//   4. apply        through the destination's own writer (bounded for MEMORY.md, appendInsight for
//                   the queue, an atomic append under the EXCLUSIVE memory lock for a persona log), then the blob
//                   learns the post-hash
//   5. audit        candidate -> applied, audit line, telemetry row
//   6. proof        the route's targeted test runs; on FAIL the apply is ROLLED BACK automatically
//                   (pre-image restored, audit `rolled-back reason: test failed`, status back to
//                   proposed with `lastFailure`) unless `--keep-on-fail` was passed, which is audited
import nodeFs from "node:fs";
import { join } from "node:path";
import { appendLaneEntry, LESSON_LANE, mergeInto, retractLaneEntry } from "./design-log-lanes.mjs";
import { appendInsight } from "./harness-insights.mjs";
import { assertPreviewed, resolveApproval } from "./lesson-approve.mjs";
import { appendAudit, writeCandidate } from "./lesson-events.mjs";
import { missingEntries } from "./lesson-reconcile.mjs";
import {
  execRunner,
  lessonTelemetry,
  loadFor,
  readText,
  restoreGuarded,
  sha,
  underLogLock,
  writeRollbackBlob,
} from "./lesson-rollback.mjs";
import {
  isCanonicalDestination,
  LOG_PREAMBLE,
  renderInsert,
  renderLogEntry,
  routeFor,
} from "./lesson-routes.mjs";
import { guardedReplace } from "./lib/persona-log-write.mjs";
import { migrateRelocated } from "./lib/relocated-file.mjs";
import { boundedWrite, overflowPathFor } from "./memory-write.mjs";
import { DESIGN_LOG } from "./paths.mjs";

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
  if (route.destination === DESIGN_LOG) {
    // The design log is written ONLY through Civi's merge (design-log-lanes.mjs): the lesson joins
    // the `lessons` lane, then the merge (we already hold the log's exclusive lock) folds it — and
    // any other unmerged lane entry — in, numbered, through guardedReplace.
    const [head, ...rest] = renderLogEntry(route, c, before ?? "").split("\n");
    const title = head.replace(/^## \d+\. /, "");
    const rec = { title, body: rest.join("\n"), raw: true, lessonId: c.id };
    out.laneEntry = appendLaneEntry(LESSON_LANE, rec, { root }).id;
    mergeInto(root, before, { fsLike, seed: `${route.title}\n\n${LOG_PREAMBLE}\n` });
    return;
  }
  const { after } = renderInsert(route, c, before ?? "");
  if (route.kind === "memory-gotcha") {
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
  } else guardedReplace(dest, before, after, { fsLike }); // persona log: re-read, replace, verify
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
    lockOpts = {},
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
  // 3-4 as one transaction. A persona log is also appended by concurrent approvals and rewritten
  // by archival, so it runs under the EXCLUSIVE lock: a held lock throws a retriable LockBusyError
  // before anything (blob included) is written; the preview is RE-CHECKED under the lock (an
  // approval that waited never appends to a log its approver did not review); and the append
  // re-reads the log right before replacing it (a change is a retriable conflict). That re-read is
  // not an atomic compare-and-swap; the rare loss it cannot stop is detected below and restored by
  // `reconcile` (lesson-reconcile.mjs).
  const blob = underLogLock(
    route,
    dest,
    () => {
      if (route.kind === "md-log") assertPreviewed(root, c, { fsLike });
      migrateRelocated(root, route.destination, fsLike); // a legacy log moves, never gets shadowed
      const before = readText(dest, fsLike);
      const b = {
        id,
        destination: route.destination,
        preImage: before,
        postHash: null,
        appliedAt: ts,
        by: who,
        approvalSource: approval.source,
      };
      writeRollbackBlob(root, b, fsLike); // 3
      applyWrite(route, c, dest, before, out, { root, fsLike, now }); // 4
      b.postHash = sha(readText(dest, fsLike));
      writeRollbackBlob(root, b, fsLike);
      return b;
    },
    { fsLike, lockOpts },
  );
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
  // Detection only, in-process: an approved entry missing from this log (a lost write — see
  // lesson-reconcile.mjs) is reported here, after every approve; `reconcile` restores it.
  if (route.kind === "md-log") {
    const missing = missingEntries(root, { fsLike, destination: route.destination });
    if (missing.length) {
      out.missing = missing.map((m) => m.id);
      out.warning = `[lessons] approved entr${missing.length === 1 ? "y" : "ies"} missing from ${route.destination}: ${out.missing.join(", ")} — run: node .playdreams/scripts/lesson-propose.mjs reconcile`;
    }
  }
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
  underLogLock(
    route,
    dest,
    () =>
      restoreGuarded(
        dest,
        blob,
        `${route.destination} changed since lesson ${id} was applied — auto-rollback refused; the failing entry stays, remove it by hand`,
        fsLike,
      ),
    { fsLike, lockOpts },
  );
  if (out.laneEntry) retractLaneEntry(LESSON_LANE, out.laneEntry, { root }); // never re-merged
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
