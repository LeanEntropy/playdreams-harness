// The take half of the art group's paid entries (split out of actions-art.mjs at the 300-line cap):
// the shared call helpers, a take batch's quote, a retake's body and the take runner.
import { randomUUID } from "node:crypto";
import { spendCaps } from "../sprite-studio-budget.mjs";
import { jobCheckout } from "../sprite-studio-checkout-state.mjs";
import { generateTakes } from "../sprite-studio-generate.mjs";
import { defaultImportFn, driveTakes } from "../sprite-studio-generate-run.mjs";
import { StoreError } from "../sprite-studio-ids.mjs";
import { runPaid } from "../sprite-studio-paid-work.mjs";
import {
  drivableTakes,
  planTakes,
  takeDeps,
  takeOffer,
  takeOpts,
  takeQuote,
} from "../sprite-studio-take-plan.mjs";
import { takePrompt } from "../sprite-studio-take-provenance.mjs";
import { readTakeJob } from "../sprite-studio-take-run.mjs";
import { retiredModel } from "../video-providers/retired-models.mjs";
import { actorFor } from "./art-actor.mjs";
import { untrusted } from "./untrusted.mjs";

export const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
export const studioOf = (deps) => {
  if (!deps?.studio?.root) throw fail(503, "NO_STUDIO", "the studio store is not mounted");
  return deps.studio;
};
export const opId = () => `op_${randomUUID().replace(/-/g, "")}`;
export const keyOf = (meta) => meta.approval?.requestId ?? `pk_${randomUUID().replace(/-/g, "")}`;
export const actorOf = (deps, meta) => actorFor(meta, { chat: deps.chat, login: deps.login });
// The call passed invoke's gate (page key, approved card, the human terminal): reserve's threshold.
// A headless run under the threshold is approved by the threshold itself, so reserve still checks it.
export const approvedOf = (meta) =>
  meta.approval?.status === "approved" && meta.approval?.via !== "within-threshold";

/** A take batch's quote: the full plan with a store (subject, start frame), else from the body. */
export const takeBatchQuote = (args, deps) =>
  deps?.studio?.root
    ? planTakes(deps.studio, args).quote
    : takeQuote(takeOffer({}, args), args.prompt ?? "");

/**
 * A take of a model that is no longer offered can be redone with its replacement, but only by a call
 * that names it: the refusal carries the new model and price, so the user sees both first.
 */
function assertStillOffered(req, body) {
  const gone = retiredModel(req.modelId);
  if (!gone) return;
  const now = { ...body, model: gone.replacement };
  const { usd } = takeQuote(takeOffer({}, now), now.prompt);
  throw new StoreError(
    "MODEL_RETIRED",
    `${gone.gone}. This take can be redone with ${gone.replacementLabel} (${gone.replacement}): ${now.durationSec} s, up to $${usd.toFixed(2)} each. Show the user the new model and price first; if they agree, repeat the call with model: "${gone.replacement}".`,
  );
}

/** A retake's body: the stored take's own request, with any stated field overriding it. */
export function retakeBody(args, deps) {
  const { takeId, ...rest } = args;
  const ids = { characterId: args.characterId, actionId: args.actionId, takeId };
  const req = (deps?.readTakeJob ?? readTakeJob)(deps?.studio?.root, ids).request ?? {};
  if (typeof req.modelId !== "string")
    throw new StoreError("NOT_FOUND", `${takeId} has no stored generation request to retake`);
  const body = {
    characterId: args.characterId,
    actionId: args.actionId,
    prompt: takePrompt(req.prompt).user ?? "",
    model: req.modelId,
    durationSec: req.durationSec,
    aspectRatio: req.aspectRatio,
    count: 1,
    ...rest,
  };
  if (args.model === undefined) assertStillOffered(req, body);
  return body;
}

export async function runTakes(body, deps, meta) {
  const studio = studioOf(deps);
  const plan = planTakes(studio, body);
  const label = `video for ${body.characterId}/${body.actionId}`;
  const submit = () =>
    generateTakes(
      studio.root,
      takeOpts(
        { ...studio, caps: studio.caps ?? spendCaps(studio.repoRoot ?? ".", process.env) },
        plan,
        {
          idempotencyKey: keyOf(meta),
          operationId: opId(),
          actor: actorOf(deps, meta),
          approved: approvedOf(meta),
          checkout: jobCheckout(studio.root, meta?.target),
        },
      ),
      takeDeps(studio, plan),
    );
  const out = await runPaid(studio.paidWork, label, submit);
  const drivable = drivableTakes(plan, out);
  if (drivable.length && studio.deps?.autoDrive !== false)
    driveTakes(
      studio.root,
      drivable,
      {
        provider: plan.provider,
        ctx: plan.providerCtx,
        importFn: studio.deps?.importFn ?? defaultImportFn,
      },
      { paid: studio.paidWork, ...studio.deps?.driveOpts },
    ).catch((e) => console.error(`[playdreams] driveTakes: ${e.message}`));
  const { results, ...rest } = out;
  return { ...rest, ...untrusted({ results: results ?? [] }) };
}
