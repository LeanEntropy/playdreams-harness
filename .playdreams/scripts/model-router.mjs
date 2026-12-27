import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import {
  CONCISE_DIRECTIVE,
  CONCISE_MARKER,
  FAMILY_PROFILES,
  familyOf,
  MODEL_PROFILES,
  profileFor,
} from "./lib/model-profiles.mjs";
import { parseCliArgs } from "./lib/model-router-cli.mjs";
import { notCheckedNote, rankIn, readRouting } from "./lib/routing-config.mjs";

// Per-task-type model tiers. A project changes a task's model with the `routing` section of
// .playdreams/config.json ("routing": { "implement": "fable" }), never here. The split:
//   opus   — CODE authoring (planning + implementation), high-level design / judgment /
//            synthesis (brief, gdd, architecture, art-direction, reconcile), AND code review
//            (see the reviewer floor below).
//   sonnet — web/technical research and docs. Default fallback; a stuck sonnet dispatch
//            escalates to opus (escalate=true — repeated failure / hard bug / major refactor).
//   haiku  — mechanical validation and cheap structural checks (validation, json-check,
//            file-audit). Escalation is ONE step: a stuck haiku dispatch goes to sonnet.
//
// REVIEWER FLOOR (binding): a reviewer is NEVER a weaker model than the one that authored the
// work — reviewer tier >= author tier. Sonnet must not review opus/fable output. `review` is
// therefore resolved RELATIVE to the author: `modelFor('review', { authoredBy })`. With no
// declared author it defaults to opus, the SAFE choice — `implement` → opus is the dominant
// case, and a too-strong reviewer is merely expensive while a too-weak one is unsafe.
// Ordering: haiku < sonnet < {opus, fable}; opus and fable are PEER top tiers (either may
// review the other). Peer status is about REVIEW STRENGTH only — run-cost.mjs prices `fable`
// at its own (higher) list rate.
// An EXTERNAL reviewer — `gpt-5.6-terra` (≈ opus) or `gpt-5.6-sol` (≈ fable) via `codex exec` — is
// a sanctioned review path (cross-provider adversarial plan/code review), not a router tier: the
// router speaks in Claude tier aliases that `Task`/`Agent` accepts as `model:`.
// The point is not the defaults but that the orchestrator logs (via run-log) which model ran
// which task and whether it passed.

// Tier strength. Equal rank = peers (opus/fable). The ordering is data, not prose, so
// "weaker" is decidable in code.
export const TIER_RANK = Object.freeze({ haiku: 0, sonnet: 1, opus: 2, fable: 2 });

// Review tier used when the caller declares no author. Safe, not cheap (see REVIEWER FLOOR).
export const DEFAULT_REVIEW_TIER = "opus";

// Task types whose model is resolved against the authoring tier.
const REVIEW_TASKS = new Set(["review", "screenshot-review"]);

export const TIERS = {
  // opus: code authoring + high-level design / judgment / synthesis
  brief: "opus",
  gdd: "opus",
  architecture: "opus",
  "art-direction": "opus",
  reconcile: "opus",
  plan: "opus",
  implement: "opus",
  // opus: code review — author-relative, defaulting to the safe tier (reviewer >= author)
  review: DEFAULT_REVIEW_TIER,
  // sonnet: web/technical research, docs (default; escalate to opus on repeated failure)
  research: "sonnet",
  "doc-update": "sonnet",
  // screenshot-review judges pixels against art-direction, not authored code: cheap by default,
  // but it still respects the floor when the caller declares an author.
  "screenshot-review": "sonnet",
  // haiku: mechanical validation + cheap structural checks (escalate one step, to sonnet)
  validation: "haiku",
  "json-check": "haiku",
  "file-audit": "haiku",
};

// The table with the project's `routing` setting over it (`root` defaults to this installation).
export function tiersFor(root) {
  return { ...TIERS, ...readRouting(Object.keys(TIERS), { root }).routing };
}

// Strength of a tier. Throws on an unknown name: a typo or a full model id ("claude-opus-5",
// "gpt-5.5") is a programming error, and defaulting it would silently reintroduce the
// under-powered review this floor exists to prevent.
//
// The guard is `typeof` + `Object.hasOwn`, NOT `TIER_RANK[tier] === undefined`. A plain lookup
// also resolves INHERITED keys, so `rankOf("__proto__")` returned Object.prototype (never
// undefined, never throwing) and `modelFor('review',{authoredBy:'__proto__'})` handed back the
// literal string "__proto__" as the model. `hasOwn` also stops a non-string key coercing —
// `["opus"]` used to pass as "opus". Own string keys only.
export function rankOf(tier) {
  if (typeof tier !== "string" || !Object.hasOwn(TIER_RANK, tier)) {
    throw new TypeError(
      `unknown model tier: ${JSON.stringify(tier)} (valid: ${Object.keys(TIER_RANK).join(", ")})`,
    );
  }
  return TIER_RANK[tier];
}

// Is `taskType` a DECLARED task type? Same own-key discipline as rankOf, for the same reason:
// `TIERS["__proto__"]` is an object, and returning it as a "model" is nonsense.
export function isTaskType(taskType) {
  return typeof taskType === "string" && Object.hasOwn(TIERS, taskType);
}

// The project's setting, and a name's rank under it: null = a model the setting names whose strength
// nothing here knows. A name that is neither a tier nor in the setting still throws.
const projectRouting = () => readRouting(Object.keys(TIERS)).routing;
const rankWith = (name, routing) => rankIn(name, { ranks: TIER_RANK, rankOf, routing });

// May `reviewerTier` review work authored by `authoredBy`? (reviewer >= author). A side with no known
// rank does not stop the review: resolveReview().rankChecked says whether the floor was checked.
export function canReview(reviewerTier, authoredBy, routing = projectRouting()) {
  const [reviewer, author] = [rankWith(reviewerTier, routing), rankWith(authoredBy, routing)];
  return reviewer === null || author === null || reviewer >= author;
}

// Resolve a review tier against the authoring tier. Never returns below the floor: a valid but
// too-weak `prefer` is RAISED (with a reason), never honoured.
//   { taskType, authoredBy, prefer } -> { model, authoredBy, requested, raised, rankChecked, reason }
export function resolveReview({ taskType = "review", authoredBy, prefer, routing } = {}) {
  const named = routing ?? projectRouting();
  const tableTier = isTaskType(taskType) ? (named[taskType] ?? TIERS[taskType]) : undefined;
  const requested = prefer ?? tableTier ?? DEFAULT_REVIEW_TIER;
  const requestedRank = rankWith(requested, named);
  // No declared author: `review` falls back to the safe default; other review-family tasks keep
  // their own table default (nothing to compare against).
  const floorTier = authoredBy ?? (taskType === "review" ? DEFAULT_REVIEW_TIER : requested);
  const floorRank = rankWith(floorTier, named);
  const rankChecked = requestedRank !== null && floorRank !== null;
  const result = {
    model: requested,
    authoredBy: authoredBy ?? null,
    requested,
    raised: false,
    rankChecked,
  };
  if (!rankChecked) return { ...result, reason: notCheckedNote(requested, floorTier) };
  if (requestedRank >= floorRank) return { ...result, reason: null };
  // Raise to the house default when it clears the floor, else to the author's own tier.
  const model = rankOf(DEFAULT_REVIEW_TIER) >= floorRank ? DEFAULT_REVIEW_TIER : floorTier;
  return {
    ...result,
    model,
    raised: true,
    reason: `reviewer tier raised ${requested} → ${model}: a reviewer is never weaker than the author (${floorTier})`,
  };
}

export function modelFor(taskType, opts = {}) {
  // Validate the caller's input BEFORE the escalate short-circuit. escalate answers "opus", which
  // satisfies every floor — but it must not LAUNDER a typo'd tier past validation, or the same
  // call silently changes meaning the day escalate is dropped. Validated even on a non-review task
  // (authoredBy is a review concept there, so it does not change the tier — but a typo must still
  // surface). `!= null` on purpose: null and undefined both mean "not declared", matching
  // resolveReview's `authoredBy ?? …` coalesce, so the two entry points can't disagree.
  const routing = opts.routing ?? projectRouting();
  if (opts.authoredBy != null) rankWith(opts.authoredBy, routing);
  if (opts.prefer != null) rankWith(opts.prefer, routing);
  // A declared author IS the request to engage the reviewer floor. If the task type is not in the
  // table the floor cannot be applied, and the generic fallback below would answer `sonnet` — the
  // exact weaker-than-author result the floor exists to prevent, from a one-letter slip. Surface
  // it. With no author there is no floor to violate, so the historical fallback stands.
  if (opts.authoredBy != null && !isTaskType(taskType)) {
    throw new TypeError(
      `unknown task type: ${JSON.stringify(taskType)} (with authoredBy=${JSON.stringify(
        opts.authoredBy,
      )}; valid: ${Object.keys(TIERS).join(", ")})`,
    );
  }
  // `escalate` is the orchestrator's convention for a stuck sonnet run AND for a fable dispatch
  // that came back with a refusal — nothing here detects a refusal; opus is one of Fable 5.1's
  // two permitted fallback targets (Opus 4.8 / Opus 5), so the answer is right in both cases.
  const model = isTaskType(taskType) ? (routing[taskType] ?? TIERS[taskType]) : "sonnet";
  if (opts.escalate) return model === "haiku" ? "sonnet" : "opus";
  if (REVIEW_TASKS.has(taskType)) {
    const { authoredBy, prefer } = opts;
    const r = resolveReview({ taskType, authoredBy, prefer, routing });
    // Observable: a requested too-weak tier (the caller's or the setting's) is reported, not
    // silently swapped, and so is a floor that could not be checked.
    const asked = prefer != null || Object.hasOwn(routing, taskType);
    if ((r.raised && asked) || !r.rankChecked) console.warn(`[model-router] ${r.reason}`);
    return r.model;
  }
  return model;
}

// --- Per-model profiles (data in lib/model-profiles.mjs; re-exported so callers keep one import) ---
export { CONCISE_DIRECTIVE, CONCISE_MARKER, familyOf, MODEL_PROFILES, profileFor };

// The PROFILE behind a tier alias (what `model: "opus"` is prompted as). Version-free: it is the
// family's default profile (lib/model-profiles.mjs FAMILY_PROFILES), whatever version the alias runs
// today, so a new release needs no edit here. Tier resolution never reads it.
export const TIER_MODELS = Object.freeze({ opus: FAMILY_PROFILES.opus });

export function currentModelFor(tier) {
  return typeof tier === "string" && Object.hasOwn(TIER_MODELS, tier) ? TIER_MODELS[tier] : null;
}

// The injectable concise/response-structure directive for a model, or null when it has no profile.
export function conciseDirective(model) {
  return profileFor(model)?.conciseDirective ?? null;
}

// The prompt directive for a concrete model (its profile's `directive`), or null with no profile.
export function directive(model) {
  return profileFor(model)?.directive ?? null;
}

// The model a sonnet/haiku/fable tier alias runs, for PROMPT data only (hooks/model-directive.mjs).
// Separate from TIER_MODELS on purpose: that map binds opus alone and drives the concise gate.
export const PROMPT_MODELS = Object.freeze({
  sonnet: FAMILY_PROFILES.sonnet,
  haiku: FAMILY_PROFILES.haiku,
  fable: FAMILY_PROFILES.fable,
});

// The directive for a tier alias (via PROMPT_MODELS) or a concrete model id; null for anything else,
// including the bare "opus" tier (the concise gate owns opus) and non-strings. Never throws.
export function promptDirectiveFor(modelOrTier) {
  if (typeof modelOrTier !== "string") return null;
  const id = Object.hasOwn(PROMPT_MODELS, modelOrTier) ? PROMPT_MODELS[modelOrTier] : modelOrTier;
  return directive(id);
}

// CLI: node model-router.mjs <taskType> [--authoredBy <tier>] [--prefer <tier>] [--escalate]
//                            [--feature <id>]   # escalates once the feature's durable implementer
//                                               # retries reach 2 (lib/retry-escalation.mjs)
//      node model-router.mjs profile <model>   # the model profile as JSON
//      node model-router.mjs concise <model>   # the injectable concise directive
//      node model-router.mjs directive <model> # the model's prompt directive
// Argument parsing lives in lib/model-router-cli.mjs (re-exported for callers and tests).
export { parseCliArgs };

const PROFILE_SUBCOMMANDS = new Set(["profile", "concise", "directive"]);

// The profile subcommands, intercepted before the task-type path so a keyword is never parsed as a
// task type. An unknown model fails loudly: the output feeds a dispatch.
function runProfileSubcommand(sub, argv) {
  const model = argv[1];
  if (model === undefined || argv.length > 2) {
    throw new TypeError(`usage: model-router.mjs ${sub} <model>`);
  }
  const profile = profileFor(model);
  if (profile == null) {
    const known = Object.keys(MODEL_PROFILES).join(", ");
    throw new TypeError(`no profile for model: ${JSON.stringify(model)} (known: ${known})`);
  }
  if (sub === "concise") return profile.conciseDirective;
  if (sub === "directive") return profile.directive;
  return JSON.stringify(profile, null, 2);
}

const entry = process.argv[1];
// An async IIFE, not top-level await: hooks import this module, and TLA would make it async for them.
if (entry && import.meta.url === pathToFileURL(entry).href)
  (async () => {
    try {
      const argv = process.argv.slice(2);
      if (PROFILE_SUBCOMMANDS.has(argv[0])) {
        console.log(runProfileSubcommand(argv[0], argv));
      } else {
        const { taskType, feature, ...opts } = parseCliArgs(argv);
        // Lazy: only a --feature call loads the retry ledger.
        if (feature)
          opts.escalate ||= (await import("./lib/retry-escalation.mjs")).retryEscalation(
            feature,
          ).escalate;
        // Validated up front so an unknown task type is rejected whether or not an author was
        // declared — the CLI has no caller to fall back for, and `sonnet` from a typo is the bug.
        if (!isTaskType(taskType)) {
          throw new TypeError(
            `unknown task type: ${JSON.stringify(taskType)} (valid: ${Object.keys(TIERS).join(", ")})`,
          );
        }
        for (const p of readRouting(Object.keys(TIERS)).problems)
          console.error(`[model-router] WARNING: ${p}`);
        console.log(modelFor(taskType, opts));
      }
    } catch (err) {
      console.error(`[model-router] ${err.message}`);
      process.exit(1);
    }
  })();
