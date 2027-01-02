// plan-lint-reference — the reference-lane rules for plan-lint. Run EARLY, at plan time: a plan on
// the reference lane may not proceed while the design documents it builds from carry unprovenanced
// claims. The design checkpoint's own verdict (design-provenance) is surfaced here as a BLOCKING
// plan violation so the author sees it before writing code, not at the write gate.
//
// BOTH `fail` AND `unverifiable` BLOCK. A `fail` is a live untagged/ghost-id claim; an `unverifiable`
// is "no design document, or the audit could not decide". A plan built on a design that cannot be
// trusted is a plan that invents mechanics — which is the exact failure this lane exists to stop, so
// the "cannot judge" case is not a pass here.
//
// `video-read-citation` (Task 1.6): a plan that pastes a `/read-video` hand-off block DECLARES a
// dependency on that read, and every M-### it commits to must resolve at the read's current basis.
// `check-plan` is graded PER declared read (checkPlanVerdict, scoped by read identity). `fail`/`absent`
// block on any lane; `unverifiable` (drift, or nothing cites this read) blocks ONLY on a reference
// project — off the reference lane it is advisory, surfaced but non-blocking.
import path from "node:path";

const listOf = (x) => (Array.isArray(x) ? x : []);

export function referenceRules(
  text,
  { referenceProject = false, designVerdict = null, videoReads = [] } = {},
) {
  const violations = [];

  for (const { root, check } of listOf(videoReads)) {
    const { v } = check({ readRoot: root, text });
    if (v.status === "pass") continue;
    const blocking =
      v.status === "fail" ||
      v.status === "absent" ||
      (v.status === "unverifiable" && referenceProject);
    violations.push({
      rule: "video-read-citation",
      blocking,
      status: v.status,
      path: `read ${path.basename(root)}`,
      message: `check-plan against read "${path.basename(root)}" is ${v.status}: ${v.reason ?? v.detail ?? ""} — a plan that pastes this read's hand-off block owes a resolvable M-### for every constant it commits to, at the read's current basis.`,
    });
  }

  if (!referenceProject) return violations;

  if (
    designVerdict &&
    (designVerdict.status === "fail" || designVerdict.status === "unverifiable")
  ) {
    const why = designVerdict.reason ?? designVerdict.detail ?? "unprovenanced design claim";
    violations.push({
      rule: "untagged-design-claim",
      blocking: true,
      status: designVerdict.status,
      message: `the design documents this plan builds from do not pass provenance (${designVerdict.status}): ${why}. Fix docs/ before planning implementation — a plan built on an unprovenanced brief invents mechanics the footage never showed.`,
    });
  }
  return violations;
}
