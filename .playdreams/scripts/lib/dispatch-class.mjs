// Dispatch declarations shared by the routing, contract and feature gates.
// A project may have an older seeded router. Detect its floor API before using it.
import * as router from "../model-router.mjs";
import { namedInRouting, readRouting } from "./routing-config.mjs";

export function routerApi() {
  const { TIER_RANK, rankOf, modelFor } = router;
  if (!TIER_RANK || typeof rankOf !== "function" || typeof modelFor !== "function") return null;
  return { TIER_RANK, rankOf, modelFor };
}

// The declaration is a whole LINE and nothing else — outside fences. Leading indentation is
// tolerated (a pasted wrapper may be indented); anything else on the line, backticks included,
// disqualifies it. The token is upper-case-only on purpose: `authoredBy` is the router's CLI flag
// and appears all over the docs, `AUTHORED-BY:` appears only where a dispatch means it.
const AUTHOR_DECL_LINE_RE = /^[ \t]*AUTHORED-BY[ \t]*:[ \t]*(\S+)[ \t]*$/;
const REVIEWER_BRIEF_LINE_RE = /^[ \t]*BRIEF[ \t]*:[ \t]*reviewer[ \t]*$/;
const FENCE_RE = /^[ \t]*(?:```|~~~)/;

// What the dispatch IS, per its own label. Not read from the prompt body.
const REVIEW_INTENT_RE = /\brevie(?:w|ws|wed|wer|wing)\b/i;

export function isTier(x, api = routerApi()) {
  return !!api && typeof x === "string" && Object.hasOwn(api.TIER_RANK, x);
}

/** The project's own model choice (config.json `routing`); `root` defaults to this installation. */
export const projectRouting = (root) =>
  readRouting(Object.keys(router.TIERS ?? {}), { root }).routing;

/** A name the floor may compare: a tier, or a model the project's `routing` setting names. */
export const isKnownModel = (x, api = routerApi(), routing = projectRouting()) =>
  isTier(x, api) || (!!api && namedInRouting(x, routing));

// Every match of `lineRe` (non-global, anchored to one whole line) over the lines of `text` that sit
// OUTSIDE fenced code blocks. The one whole-line declaration parser: AUTHORED-BY here, FEATURE: in
// feature-contract-gate.mjs. A quoted snippet is documentation, never a declaration.
export function wholeLineMatches(text, lineRe) {
  const out = [];
  let fenced = false;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (FENCE_RE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const m = lineRe.exec(line);
    if (m) out.push(m);
  }
  return out;
}

// The single author this text declares, a tier or a model the setting names; null when none, only
// unrecognized values, or more than one distinct tier (ambiguous -> fail open).
export function declaredAuthorTier(text, api = routerApi(), routing = undefined) {
  if (typeof text !== "string" || !text.includes("AUTHORED-BY")) return null;
  const found = new Set();
  const named = routing ?? projectRouting();
  for (const m of wholeLineMatches(text, AUTHOR_DECL_LINE_RE))
    if (isKnownModel(m[1], api, named)) found.add(m[1]);
  return found.size === 1 ? [...found][0] : null;
}

export function isReviewDispatch(toolInput) {
  const label = `${toolInput?.description ?? ""} ${toolInput?.subagent_type ?? ""}`;
  if (REVIEW_INTENT_RE.test(label)) return true;
  // A reviewer dispatch asks for the reviewer brief on its own line; that line is deliberate enough to trust.
  return wholeLineMatches(toolInput?.prompt, REVIEWER_BRIEF_LINE_RE).length > 0;
}

/** A review by DECLARATION: a whole `AUTHORED-BY: <tier>` or `BRIEF: reviewer` line in the prompt. */
export function isDeclaredReview(toolInput, routing = undefined) {
  const prompt = typeof toolInput?.prompt === "string" ? toolInput.prompt : "";
  return (
    declaredAuthorTier(prompt, routerApi(), routing) !== null ||
    wholeLineMatches(prompt, REVIEWER_BRIEF_LINE_RE).length > 0
  );
}

const ROLE_IMPL_RE = /^[ \t]*ROLE:[ \t]*impl[ \t]*$/;

/** True when the prompt declares a whole `ROLE: impl` line outside any fence. */
export function isImplRole(prompt) {
  return typeof prompt === "string" && wholeLineMatches(prompt, ROLE_IMPL_RE).length > 0;
}

/** Explicit review declarations outrank ROLE: impl. Descriptive labels never change the class. */
export function dispatchClass(toolInput, routing = undefined) {
  if (isDeclaredReview(toolInput, routing)) return "review";
  return isImplRole(toolInput?.prompt) ? "impl" : "other";
}
