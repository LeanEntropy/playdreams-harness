// PreToolUse(Task|Agent) core: the production-lane FEATURE safeguards a dispatch carries, in code
// (plan 8.1). Path-agnostic — every implementer dispatch (the native loop, /execute-plan, or a hand-written
// one) is held to the same law. Runs after feature-contract-gate (which starts/resumes the declared feature) and
// after ownership-grant (so a dispatch refused there never spends a fix attempt).
//
// WHAT A DISPATCH IS comes from its EXPLICIT declaration lines, never its description (review fix #7):
//   REVIEW       a whole `AUTHORED-BY: <tier>` or `BRIEF: reviewer` line (model-routing-gate
//                isDeclaredReview). A description such as "Fix review findings" never makes a repair a
//                review; a review-LABELLED dispatch without a declaration gets an advisory only.
//   IMPLEMENTER  a whole `ROLE: impl` line and no review declaration.
//
// IMPLEMENTER dispatch, production lane, stage implementation:
//   1. CONTRACT PIN — while a feature is active (built|reviewed|fixed) and has a contract, the dispatch
//      must declare it (`FEATURE: <ID>`) or opt out with the whole line `FEATURE: none`. Otherwise DENY.
//   2. LIFECYCLE + FIX BUDGET (lib/feature-impl-ledger.mjs) — for the active feature: a fresh feature
//      enters `built` (opens the verify epoch); a dispatch after a review reject (status `reviewed`, or
//      an OPEN REJECTION recorded when the review landed — lib/review-findings.mjs — whatever the
//      status) spends one fix attempt from the ledger. Exhausted -> DENY: stop and ask the user.
//      The debit leaves the rejection open until a passing re-review of the repaired feature.
//   3. TEST-FIRST — the dispatch enrolls the feature (marker file + ledger flag) and is recorded on its
//      test-first record, which puts it under the turn-end red/green/integrity rule.
// REVIEW dispatch:
//   - resuming an existing agent (`resume:`) is DENIED: a review is always a FRESH context, never the
//     implementer's own (self-review).
//   - declaring a feature: must carry `AUTHORED-BY: <tier>` and a `model:` tier that clears the
//     reviewer floor (model-routing-gate floorCheck, the router's rank). Otherwise DENY. Allowed, it
//     leaves a pending entry so the findings land in var/reviews/<ID>.jsonl when it stops. A model
//     only the project's `routing` setting names has no rank: allowed, recorded "rank not checked".
//
// Everything else allows. A hook failure allows and says so (fail-open, stated).
import { join } from "node:path";
import { dispatchClass, projectRouting, routerApi } from "../scripts/lib/dispatch-class.mjs";
import { listContractIds } from "../scripts/lib/feature-contract-store.mjs";
import { harnessRoot } from "../scripts/lib/repo-root.mjs";
import { openRejection, recordPendingReview } from "../scripts/lib/review-findings.mjs";
import { RANK_NOT_CHECKED } from "../scripts/lib/routing-config.mjs";
import { isNewFeature, recordImplDispatch } from "../scripts/lib/test-first-store.mjs";
import { HARNESS_ROOT, SCOPE_STATE } from "../scripts/paths.mjs";
import { GateError, loadState, saveState } from "../scripts/scope-state.mjs";
import { parseDeclarations } from "./feature-contract-gate.mjs";
import { isDispatchTool } from "./hook-io.mjs";
import { implLedgerStep } from "./lib/feature-impl-ledger.mjs";
import {
  declaredAuthorTier,
  floorCheck,
  isReviewDispatch,
  wholeLineMatches,
} from "./model-routing-gate.mjs";

const NONE_RE = /^[ \t]*FEATURE:[ \t]*none[ \t]*$/;
const ACTIVE = new Set(["built", "reviewed", "fixed"]);

export const declaresNone = (prompt) => wholeLineMatches(prompt, NONE_RE).length > 0;

const deny = (reason) => ({ block: true, reason: `BLOCKED (feature-dispatch): ${reason}` });

function reviewDecision(payload, ti, prompt, ids, rootOpt, routing) {
  if (typeof ti.resume === "string" && ti.resume.trim())
    return deny(
      `a review must be a FRESH dispatch, but this one resumes agent ${ti.resume.trim()} — a resumed context may be the implementer's own (self-review).\n  Drop resume: and dispatch a new reviewer.`,
    );
  if (!ids.length) return { block: false };
  const authoredBy = declaredAuthorTier(prompt, routerApi(), routing);
  if (!authoredBy)
    return deny(
      "a review of a feature must state the author's tier and its own model so the reviewer floor holds.\n" +
        "  Add the whole line  AUTHORED-BY: <implementer tier>  and pass model: from  node .playdreams/scripts/model-router.mjs review --authoredBy <tier>",
    );
  const model = typeof ti.model === "string" ? ti.model.trim() : "";
  const floor = floorCheck(model, authoredBy, routerApi(), routing);
  if (!floor.ok)
    return deny(
      `the reviewer floor does not hold for this feature review — ${floor.reason}\n` +
        `  node .playdreams/scripts/model-router.mjs review --authoredBy ${authoredBy}`,
    );
  const root = rootOpt ?? harnessRoot(payload.cwd ?? HARNESS_ROOT);
  recordPendingReview(root, payload.tool_use_id, {
    features: ids,
    model: ti.model,
    authoredBy,
    description: ti.description ?? "",
    floor: floor.rankChecked ? "checked" : RANK_NOT_CHECKED,
  });
  // model-routing-gate runs on the same payload and shows the "rank not checked" warning.
  return { block: false };
}

function implDecision(payload, prompt, ids, rootOpt) {
  const root = rootOpt ?? harnessRoot(payload.cwd ?? HARNESS_ROOT);
  const p = join(root, SCOPE_STATE);
  const s = loadState(p);
  if (!s || s.lane === "prototype" || s.stage !== "implementation") return { block: false };
  const cur = s.feature ?? {};
  const active = cur.id && ACTIVE.has(cur.status) ? cur.id : null;
  if (!ids.length) {
    if (active && !declaresNone(prompt) && listContractIds(root).includes(active))
      return deny(
        `feature ${active} is active and has a contract, but this implementer dispatch declares no feature.\n` +
          `  Add the whole line  FEATURE: ${active}  (pins the contract; the turn-end verify gate then covers the work),\n` +
          "  or  FEATURE: none  when the dispatch is genuinely unrelated to it.",
      );
    return { block: false };
  }
  const fresh = new Set(ids.filter((id) => isNewFeature(root, id, s))); // before the ledger moves
  if (cur.id && ids.includes(cur.id) && cur.status !== "done") {
    const rejection = openRejection(root, cur.id);
    let step;
    try {
      step = implLedgerStep(s, { rejected: rejection.open });
    } catch (e) {
      if (!(e instanceof GateError)) throw e;
      const why = rejection.open ? "a review rejected it" : `status ${cur.status}`;
      return deny(
        `this is a repair on ${cur.id} (${why}) and it cannot spend a fix attempt — ${e.message}`,
      );
    }
    saveState(step.state, p);
  }
  for (const id of ids)
    recordImplDispatch(root, id, {
      dispatchId: payload.tool_use_id ?? null,
      fresh: fresh.has(id),
    });
  return { block: false };
}

export function decide(payload, { root: rootOpt } = {}) {
  if (!isDispatchTool(payload?.tool_name)) return { block: false };
  const ti = payload.tool_input ?? {};
  const prompt = typeof ti.prompt === "string" ? ti.prompt : "";
  try {
    const ids = parseDeclarations(prompt).map((d) => d.id);
    const routing = projectRouting(rootOpt);
    const kind = dispatchClass(ti, routing);
    if (kind === "review") return reviewDecision(payload, ti, prompt, ids, rootOpt, routing);
    if (kind === "other") {
      if (ids.length && isReviewDispatch(ti))
        return {
          block: false,
          warn: true,
          reason:
            "[feature-dispatch-gate] this dispatch is labelled a review but declares neither AUTHORED-BY: nor BRIEF: reviewer — it is not checked as a review. Add the whole line AUTHORED-BY: <implementer tier> if it is one.",
        };
      return { block: false };
    }
    return implDecision(payload, prompt, ids, rootOpt);
  } catch (e) {
    return {
      block: false,
      warn: true,
      reason: `[feature-dispatch-gate] FAIL-OPEN: ${String(e?.message ?? e).split("\n")[0]}`,
    };
  }
}
