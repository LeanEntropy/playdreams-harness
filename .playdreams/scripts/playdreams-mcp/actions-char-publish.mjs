// char_publish (plan 2026-12-20 Task 11): publish a reviewed character draft into the game's export
// folder behind the approval card. Destructive, never paid: invoke's approvals.confirm pushes the $0
// card, the HUMAN approves it in the studio, and the retry publishes once (a used confirm is refused
// APPROVAL_USED). `resolve` freezes the plan (art-plan-store.mjs freezePlan) from the plugin's live
// snapshot of the reviewed job, so the card's digest binds the exact output, outfit, destination and
// previous manifest bytes; the handler publishes only that stored plan (meta.planDigest) and writes
// the approved requestId into the manifest entry as `approval`. A destination manifest that moved
// since the plan is refused 409 MANIFEST_MOVED, a reviewed draft that changed 409 PLAN_CHANGED.
// project-tabs.mjs builds the entry from the plugin's publish code (planPublish, publishTint) and
// pushes it beside the plugin's own entries; it never goes through that file's plugin action loop,
// which refuses destructive actions by design. No path from the args reaches the filesystem: the
// plugin resolves the destination from the configured export root (exportTarget) and the job id.
import { randomBytes } from "node:crypto";
import { freezePlan, readPlan } from "../art-plan-store.mjs";

export const CHAR_PUBLISH = "char_publish";
const APPROVAL_RE = /^apr_[0-9a-f]{24}$/;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const storeOf = (deps) => {
  const root = deps?.studio?.root;
  if (typeof root !== "string" || !root)
    throw fail(503, "NO_STUDIO", "the studio store is not mounted");
  return root;
};
// The plugin keeps its reasons private; only those a caller can act on keep their code.
const ACTIONABLE = new Set([
  "MANIFEST_MOVED",
  "PLAN_CHANGED",
  "MANIFEST_TOO_LARGE",
  "VALUES_UNREADABLE",
]);
function refused(e) {
  if (ACTIONABLE.has(e?.code)) return fail(409, e.code, String(e.message));
  if (e?.code === "NO_STUDIO") return e;
  return fail(
    409,
    "PUBLISH_REFUSED",
    "character publish refused: check the reviewed job and its revision, the configured export folder and that Local Blender jobs are on",
  );
}

/**
 * The registry entry. `planPublish(ctx, req, args)` / `publishTint(ctx, plan, approval, req)` are
 * the plugin's publish code, `action` its publishAction (schema, description), `host(deps, meta)`
 * the plugin context of this linked call (checkout-fenced, with the caller's job actor).
 */
export function charPublishEntry({ planPublish, publishTint, action, host }) {
  return {
    name: CHAR_PUBLISH,
    kind: "domain",
    scope: "write",
    target: "checkout",
    paid: false,
    destructive: true,
    button: false,
    annotations: { readOnlyHint: false, destructiveHint: true },
    description: action.description,
    schema: action.schema,
    resolve: (args, deps, meta) => {
      const root = storeOf(deps);
      let plan;
      try {
        plan = planPublish(host(deps, meta), undefined, args);
      } catch (e) {
        throw refused(e);
      }
      return freezePlan(root, plan, { repoRoot: deps.studio.repoRoot ?? "." });
    },
    handler: async (_args, deps, meta) => {
      const approval = meta?.approval?.requestId;
      if (typeof approval !== "string" || !APPROVAL_RE.test(approval))
        throw fail(403, "NO_APPROVAL", "char_publish runs only on the human's approved card");
      if (!meta.planDigest) throw fail(409, "NO_PLAN", "char_publish has no frozen plan");
      const plan = readPlan(storeOf(deps), meta.planDigest);
      try {
        return await publishTint(host(deps, meta), plan, approval);
      } catch (e) {
        throw refused(e);
      }
    },
  };
}

/**
 * The Characters page's POST publish: freeze the plan, then the destructive route seam
 * (approvals.confirmRequest), which carries the frozen plan onto the card. The page key is the human's own click and gets a fresh approval id
 * for the manifest; an approved x-pd-approval card keeps its requestId; anything else is returned
 * as is (needs_confirmation pushes the card). No approvals, no publish.
 */
export async function approvePagePublish(cfg, req, plan) {
  if (typeof cfg?.approvals?.confirmRequest !== "function" || typeof cfg.root !== "string")
    return { status: "refused", code: "APPROVAL_UNAVAILABLE" };
  const frozen = freezePlan(cfg.root, plan, { repoRoot: cfg.repoRoot ?? "." });
  const gate = await cfg.approvals.confirmRequest(req?.headers ?? {}, {
    name: CHAR_PUBLISH,
    opArgs: { planDigest: frozen.planDigest },
    planDigest: frozen.planDigest,
    plan: frozen.plan,
  });
  if (gate?.status !== "approved") return gate ?? { status: "refused" };
  const approval = gate.requestId ?? `apr_${randomBytes(12).toString("hex")}`;
  return { status: "approved", approval, plan: readPlan(cfg.root, frozen.planDigest) };
}
