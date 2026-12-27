// codex-resolve — which Codex model a review RUNS, decided before any spend: the accepted model
// for the role (or an explicit --model) at its FAMILY's tier (every Codex model is approved),
// checked against the reviewer floor, the owner's cost ceiling, the family's effort window, the
// effective minCli (the resolved executable's version) and the advisory catalog. Pure.
import * as router from "../model-router.mjs";
import { EFFORTS, parseVersion, versionBelow } from "./codex-families.mjs";
import { attestationFor, COST_CLASSES, DEFAULT_ROLE, idOk, ROLES } from "./codex-models.mjs";
import { notCheckedNote } from "./routing-config.mjs";

const costRank = (c) => COST_CLASSES.indexOf(c);
const rank = (e) => EFFORTS.indexOf(e);

// SemVer (a prerelease sorts below its release; unparseable fails closed): lib/codex-families.mjs.
export { versionBelow };

const stop = (status, reason) => ({ ok: false, status, reason });

/**
 * FALL FORWARD (owner, 2026-12-14: "All codex models should be accessible regardless!"). With no
 * explicit --model, a saved reviewer below the floor (or no saved reviewer) is replaced for THIS run
 * by an eligible model: the role's recommendation first, else the strongest eligible candidate
 * (other recommendations, the old default, priced and catalog models). Eligible = passes the floor
 * and the cost ceiling. Returns the model id, or null when none is eligible. Never writes.
 */
export function fallForwardModel(role, { policy, selection, catalog, author, exclude } = {}) {
  const ceiling = selection?.costCeiling ?? policy?.costCeiling ?? "high";
  const ok = (m) => {
    if (!idOk(m) || m === exclude) return false;
    const a = attestationFor(m, policy, selection);
    return router.canReview(a.tier, author) && costRank(a.costClass) <= costRank(ceiling);
  };
  const rec = policy?.recommended?.[role];
  if (ok(rec)) return rec;
  const pool = [
    ...Object.values(policy?.recommended ?? {}),
    policy?.priorDefault,
    ...Object.keys(policy?.pricing?.models ?? {}),
    ...(catalog?.models ?? []).map((x) => x.slug),
  ];
  const eligible = [...new Set(pool)].filter(ok);
  const tierRank = (m) => router.TIER_RANK[attestationFor(m, policy, selection).tier] ?? 0;
  return eligible.sort((a, b) => tierRank(b) - tierRank(a))[0] ?? null;
}

/** The one warning line for a fall-forward: names what was saved (and by whom) and what runs. */
function fallForwardNote(role, acc, att, author, chosen) {
  if (!acc) return `no ${role} selection: running ${chosen} (the selection file is unchanged)`;
  const who =
    acc.from === "migration" || !acc.from
      ? `the ${role} migration seed ${acc.model}`
      : `your ${role} pick ${acc.model}`;
  return `${who} is ${att.label} -> ${att.tier}, below the author (${author}): running ${chosen} for this review instead (the selection file is unchanged; \`models accept\` optionally changes the default)`;
}

/** The stop reason for an effort outside the family's [minEffort, maxEffort] or off the scale. */
function effortStop(model, att, effort) {
  if (!EFFORTS.includes(effort))
    return `reasoning effort "${effort}" is not a known reasoning effort (${EFFORTS.join(", ")})`;
  if (att.maxEffort && rank(effort) > rank(att.maxEffort))
    return `${model} is capped at "${att.maxEffort}" (family ${att.family}): reasoning effort "${effort}" is above it — pass --reasoning ${att.maxEffort} or lower`;
  if (att.minEffort && rank(effort) < rank(att.minEffort))
    return `${model} needs reasoning effort "${att.minEffort}" or higher (family ${att.family}): "${effort}" is below it — pass --reasoning ${att.minEffort} or higher`;
  return null;
}

/**
 * Resolve the reviewer for `role`: the explicit `model`, else the accepted one; a saved (or missing)
 * one below the floor falls forward (fallForwardModel, one warning). Stops before any spend
 * (ok:false + the fix) on: no eligible model, an explicit model below the author's tier (no author -> the router's
 * DEFAULT_REVIEW_TIER), a cost class above an owner-stamped ceiling, an effort outside the family
 * window or off the EFFORTS scale (`o.reasoning ?? "high"`, checked before the catalog and
 * whatever its freshness), a CLI below (or unreadable against) the effective minCli, a model missing
 * from the catalog (refresh request unless --accept-unlisted), or an effort the catalog does not
 * list. A selection is never rewritten. Throws TypeError on a typo'd role or tier.
 */
export function resolveReviewer(o) {
  const { model: explicit, authoredBy, policy, selection, catalog, cliVersion, reasoning } = o;
  const role = o.role ?? DEFAULT_ROLE;
  if (!ROLES.includes(role))
    throw new TypeError(`unknown role: ${JSON.stringify(role)} (valid: ${ROLES.join(", ")})`);
  if (typeof router.rankOf !== "function" || typeof router.canReview !== "function")
    throw new TypeError(
      "this project's model-router.mjs predates the reviewer floor (no rankOf/canReview) — update it",
    );
  const author = authoredBy ?? router.DEFAULT_REVIEW_TIER ?? "opus";
  router.canReview(author, author); // throws on a typo'd tier
  // A model only the project's `routing` setting names has no rank: the review runs, with a warning.
  const unranked =
    router.resolveReview?.({ authoredBy: author, prefer: "opus" }).rankChecked === false;
  const fix = "see: codex-review.mjs models show";
  const acc = selection?.accepted?.[role] ?? null;
  let model = explicit ?? acc?.model ?? null;
  if (model && !idOk(model)) throw new TypeError(`not a model id: ${JSON.stringify(model)}`);
  let att = model ? attestationFor(model, policy, selection) : null;
  const pre = [];
  // An explicit --model is the caller's choice: it gets an explicit floor error. A saved (or
  // missing) selection falls forward to an eligible model for this run; the file is never rewritten.
  if (!explicit && (!att || !router.canReview(att.tier, author))) {
    const chosen = fallForwardModel(role, { policy, selection, catalog, author, exclude: model });
    if (chosen) {
      pre.push(fallForwardNote(role, acc, att, author, chosen));
      model = chosen;
      att = attestationFor(chosen, policy, selection);
    } else if (!att)
      return stop("fail", `no eligible Codex model for ${role} reviews of ${author} work (${fix})`);
  }
  if (!router.canReview(att.tier, author))
    return stop(
      "fail",
      `reviewer floor: ${model} is ${att.label} -> ${att.tier}, weaker than the author (${author}) — pick a model whose family is ${author} or stronger (${fix})${explicit ? "" : `; no eligible Codex model can stand in`}`,
    );
  const ceiling = selection?.costCeiling ?? policy.costCeiling;
  if (costRank(att.costClass) > costRank(ceiling))
    return stop(
      "fail",
      `${model} is cost class ${att.costClass}, above this project's ceiling (${ceiling}) — pick another (${fix})`,
    );
  // "high" is the wrapper's own default effort (codex-review-run.mjs startRun), so an omitted
  // --reasoning is judged as what would run. The window is family data; a project pin cannot move it.
  const effort = reasoning ?? "high";
  const bad = effortStop(model, att, effort);
  if (bad) return stop("fail", bad);
  const warnings = [...pre, ...(att.notes ?? [])];
  if (unranked) warnings.push(notCheckedNote(model, author));
  const min = att.minCli;
  if (min && !parseVersion(cliVersion))
    return stop(
      "fail",
      `could not read the codex version; ${model} needs ${min} or later — check the install (codex-review.mjs models doctor)`,
    );
  if (min && versionBelow(cliVersion, min))
    return stop(
      "fail",
      `${model} needs codex ${min} or later; the resolved executable is ${cliVersion} — update codex (tool-currency.mjs plan codex)`,
    );
  const entry = catalog?.models?.find((m) => m.slug === model) ?? null;
  const state = catalog?.state ?? "unreadable";
  if (!entry && o.acceptUnlisted)
    warnings.push(
      `${model} is not in your Codex catalog (${state}); running it because --accept-unlisted was passed`,
    );
  else if (!entry && state !== "fresh")
    return stop(
      "needs-refresh",
      `${model} is not in your Codex catalog, which is ${state} — refresh it (codex-review.mjs models --refresh) or pass --accept-unlisted. Absence is not proof the model is gone.`,
    );
  else if (!entry)
    return stop(
      "fail",
      `${model} is not in your current Codex catalog (fresh) — pick another (${fix}) or pass --accept-unlisted`,
    );
  if (
    entry &&
    reasoning &&
    entry.reasoningLevels?.length &&
    !entry.reasoningLevels.includes(reasoning)
  ) {
    if (state === "fresh")
      return stop(
        "fail",
        `${model} does not list reasoning effort "${reasoning}" (it lists ${entry.reasoningLevels.join(", ")})`,
      );
    warnings.push(`reasoning effort "${reasoning}" is unchecked: the catalog is ${state}`);
  }
  return {
    ok: true,
    model,
    role,
    tier: att.tier,
    costClass: att.costClass,
    attestation: att,
    author,
    warnings,
  };
}
