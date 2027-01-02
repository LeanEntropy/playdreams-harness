// SubagentStop duties after the hand-back gate, grant clear, insights and lessons — split out of
// ownership-grant.mjs (the one SubagentStop entrypoint) for its 300-line cap. Each duty is
// independent and never throws: SubagentStop must never fail the session.
//   - Civi's design-log lanes fold into the log (3.3; lib/civi-auto-merge.mjs, a no-op for others).
//   - A feature review's findings land durably per feature (plan 8.1; lib/review-findings.mjs).

/** The reviewer's final message plus any SubagentHandback reports in its transcript. */
async function reviewerTexts(payload) {
  const { finalMessageOf } = await import("../../scripts/auto-insights.mjs");
  const { handbackTexts } = await import("../../scripts/lib/agent-lesson-hooks.mjs");
  return [finalMessageOf(payload), ...handbackTexts(payload?.agent_transcript_path)];
}

export async function runStopDuties(payload, { root, toolUseId }) {
  try {
    const { mergeOnCiviStop } = await import("../../scripts/lib/civi-auto-merge.mjs");
    mergeOnCiviStop(payload, { root });
  } catch {
    /* the next Civi start merges instead */
  }
  try {
    if (!toolUseId) return;
    const { harnessRoot } = await import("../../scripts/lib/repo-root.mjs");
    const store = await import("../../scripts/lib/review-findings.mjs");
    const reviewRoot = harnessRoot(payload?.cwd ?? root);
    if (store.hasPendingReview(reviewRoot, toolUseId))
      store.recordReviewOnStop(reviewRoot, toolUseId, await reviewerTexts(payload));
  } catch {
    /* the pending entry stays; nothing else depends on it */
  }
}
