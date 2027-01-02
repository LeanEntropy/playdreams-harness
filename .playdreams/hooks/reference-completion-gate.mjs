// The ROUTE-LEVEL completion gate for a REFERENCE project, split out of verify-feature-gate.mjs
// (300-line cap). Asked once, when a reference project moves to stage `done`: the per-feature gate
// requires smoke/tests/capture/playerDriven/artWired and has no opinion on the reference comparison,
// the per-asset audits, scene binding, the leakage canary or GDD provenance — so a whole
// footage-derived build could be declared finished having never once been compared to the footage it
// was built from. This is what forces that comparison into view. verify-feature-gate.mjs re-exports
// the decision + payload helpers, so its importers are unchanged.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { FEATURE_VERIFY } from "../scripts/paths.mjs";
import { skipDirRe } from "../scripts/reference-engine-adapter.mjs";
import { buildFingerprint, completionVerdict, RESULT_PATH } from "../scripts/reference-route.mjs";
import { sourceRevision } from "../scripts/source-fingerprint.mjs";

// Task 1.7: the capture is BOUND to the tree that rendered it. A capture record whose stamped source
// revision no longer matches the current tree gets a PRECISE STALE message (fired before the generic
// freshness walk). Returns null when the capture carries no provenance (freshness then handles it) or
// is still fresh — so an ordinary project, and a record with no revision, are untouched.
export function captureStaleReason({ cwd, engine, gameDir, readJson }) {
  const capRev = readJson(nodePath.join(cwd, FEATURE_VERIFY))?.capture?.provenance?.revision;
  if (!capRev) return null;
  const cur = sourceRevision({ root: cwd, engine, gameDir }).revision;
  return capRev === cur
    ? null
    : `STALE — the capture depicts revision ${capRev}, the tree is ${cur ?? "(unfingerprintable)"}; re-run the capture (run-capture.mjs) so it binds to the current source.`;
}

const readJson = (p) => {
  try {
    return JSON.parse(nodeFs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// Deliberately keyed on a `referenceProject` boolean AND `stage === "done"`: an ordinary project is
// untouched, and a reference project mid-build is not asked for a comparison that cannot exist until
// the features do. The boolean comes from `isReferenceProject(state)` — the ONE predicate every gate
// reads (the ledger the route actually writes stores the mode under `project.mode`, not top-level, so
// a check on `state.mode` alone was inert on a real route project).
export function referenceCompletionDecision({ referenceProject, stage } = {}) {
  if (!referenceProject)
    return { run: false, reason: "not a reference project (route-completion is reference-only)" };
  if (stage !== "done")
    return { run: false, reason: `stage ${stage ?? "?"} (route-completion is done-only)` };
  return { run: true, reason: "reference route claimed done — verifying route-level completion" };
}

export function completionBlockPayload(v) {
  return {
    decision: "block",
    reason: [
      "BLOCKED (reference route): this build may not be called done.",
      "",
      `${v.passed}/${v.required} route-level checks are a fresh PASS against the current tree.`,
      "",
      ...v.problems.map((p) => `  - ${p}`),
      "",
      "There is no way to record a verdict by hand. Run the route:",
      "  node .playdreams/scripts/reference-route.mjs",
      "",
      "The result is bound to the current BYTES of the declared build manifest, so a run that",
      "passed before the last edit is stale and must be re-run. NOT RUN is never a pass.",
    ].join("\n"),
  };
}

// A route that completed everything applicable to it, with one or more checks that could not judge
// it. This is NOT a failure and the block is not a refusal — it is the one place the distinction can
// be forced into view, because a turn that ends green is read as a verified build.
//
// THE LIST COMES FROM `cannotJudge`, WHICH IS ALSO WHAT `v.unverified` COUNTS. It used to be
// re-derived here from `v.checks`, a projection onto COMPLETION_CHECKS — so an unverified row
// outside that list made the route unverified and appeared nowhere, and the hook blocked with
// "0 could NOT judge this build:" and an empty list under it. A refusal with no content is worse
// than no refusal: it reads as a broken gate, and the next person's remedy is to disable it.
export function unvalidatedTerminalPayload(v, { acknowledged = false } = {}) {
  const cannot = v.cannotJudge ?? v.checks.filter((c) => c.status === "UNVERIFIED");
  const live = cannot.filter((c) => c.class === "unresolved-findings");
  return {
    decision: "block",
    reason: [
      `HOLD (reference route): this build is DONE-UNVALIDATED, not verified.`,
      "",
      `Dimension: ${v.calibration?.dimension ?? "?"} — calibration ${v.calibration?.status ?? "?"}.`,
      `${v.passed}/${v.required} required checks passed. ${cannot.length} could NOT judge this build:`,
      "",
      ...(cannot.length
        ? cannot.flatMap((c) => [
            `  - ${c.id} [${c.class ?? "cannot-judge"}]: ${c.reason ?? "unverified"}`,
            `      needs: ${c.needs ?? "(unrecorded)"}`,
          ])
        : [
            "  - (no per-check entry) — every check that ran passed, and the route still may not",
            `    claim verification: calibration is ${v.calibration?.status ?? "?"} for dimension`,
            `    ${v.calibration?.dimension ?? "?"}. Passing what could be applied is not being verified.`,
          ]),
      "",
      "This route may finish. It may NOT be described as verified, complete, or matching the",
      "reference. Say that in the hand-back.",
      ...(live.length
        ? [
            "",
            `${live.length} of the above (${live.map((c) => c.id).join(", ")}) report LIVE FINDINGS, not`,
            "an inapplicable check. Those are not acknowledgeable — fix what they printed, or move the",
            "rule that found them to enforcing and let it refuse the records properly. An acknowledgement",
            "is a statement that nothing more can be learned here, and that is not true of a finding.",
          ]
        : acknowledged
          ? []
          : [
              "",
              "Then acknowledge it deliberately by adding to route.json:",
              '  "acknowledgeUnvalidated": true',
              "This is recorded in the route result and printed by the route on every run afterwards —",
              "it silences the hold, not the state.",
            ]),
      "",
      "Nothing here is a refusal to ship. It is a refusal to let an unvalidated run end quietly.",
    ].join("\n"),
  };
}

// The completion run itself: the route RESULT is the record — there is no per-check file to
// hand-edit, and the fingerprint is the current BYTES of the declared build manifest under the
// engine's skip set (when an adapter is supplied), not the git index. Returns the same shape the
// per-feature gate does: { block, payload?, featureId }, plus the `verdict` behind a block.
export function runReferenceCompletion({
  state: _state,
  cwd,
  engine: _engine,
  gameDir: _gameDir,
  adapter,
} = {}) {
  const route = readJson(nodePath.join(cwd, ".playdreams/var/reference/route.json"));
  const fingerprint = buildFingerprint(
    cwd,
    route?.buildManifest ?? [],
    adapter ? { skip: skipDirRe(adapter) } : {},
  ).fingerprint;
  const v = completionVerdict(readJson(nodePath.join(cwd, RESULT_PATH)), { fingerprint });
  if (!v.ok) return { block: true, payload: completionBlockPayload(v), featureId: "", verdict: v };
  // THE TERMINAL SPLIT. `ok` answers "did everything that could run, run and pass". It does NOT
  // answer "was this build verified" — on an unvalidated route the decisive checks could not judge
  // it. A `done-unvalidated` route may finish; it may not finish SILENTLY, because the next person
  // reads a green turn as a verified build. `acknowledgeUnvalidated` clears a permanent cannot-judge
  // hold, but NEVER a live finding the project can fix.
  if (v.terminal === "done-unvalidated") {
    const acknowledged = route?.acknowledgeUnvalidated === true;
    // Only `unresolved-findings` is non-acknowledgeable — a live violation the project can fix. Every
    // other class (`cannot-judge`, `agent-mediated`) is a permanent property of the dimension or the
    // engine, so `acknowledgeUnvalidated` clears its hold.
    const live = (v.cannotJudge ?? []).filter((c) => c.class === "unresolved-findings");
    if (!acknowledged || live.length)
      return {
        block: true,
        payload: unvalidatedTerminalPayload(v, { acknowledged }),
        featureId: "",
        verdict: v,
      };
  }
  return { block: false };
}

// The Stop-hook block for a reference project the gate could not DECIDE — an unknown engine, a
// validator that threw. UNVERIFIABLE, never fail-open: a reference project's completion gate refusing
// to decide must not let the turn end quietly. The err message carries the specifics (adapterFor's
// names /select-engine/).
export function unverifiablePayload(err) {
  return {
    decision: "block",
    reason: `UNVERIFIABLE (reference lane): the turn-end verifier could not decide — ${err?.message ?? err}. A reference project's completion gate never fails open; resolve the engine (/select-engine) or repair what the message names, then finish.`,
  };
}
