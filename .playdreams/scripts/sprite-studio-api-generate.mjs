// The generate route — the ONLY picker surface that can spend money, so it takes the image route's
// money posture (sprite-studio-api-images.mjs): the Idempotency-Key is REQUIRED, and the status
// space is split by the reserve() commit line. BEFORE it, nothing is spent or allocated, so a
// refusal is a plain HTTP error the client may retry: 400 for a body this route will not accept, 402
// for the cap, 503 NO_BACKEND when nothing is configured to ask. AFTER it, money is at stake and the
// answer is ALWAYS 202 carrying per-take outcomes (submittedTakeIds + results), never a 5xx.
//
// EVERY route here runs behind checkRequest — the picker dispatcher gates the request (token, exact
// Host, and on this POST the Origin + application/json content type) before this module is reached.
// Only `generate` and `job/<c>/<a>/<t>` are in PICKER_PATHS; nothing else is served.
import { randomUUID } from "node:crypto";
import { requestTarget } from "./art-write-root.mjs";
import {
  approvedKey,
  confirmDestructive,
  requireApprovals,
  requireConfirm,
} from "./sprite-studio-api-approval.mjs";
import { onlyFields, readJsonBody, requireObject, sendJson } from "./sprite-studio-api-http.mjs";
import { requireIdempotencyKey } from "./sprite-studio-api-image-body.mjs";
import { spendCaps } from "./sprite-studio-budget.mjs";
import { jobCheckout } from "./sprite-studio-checkout-state.mjs";
import { billingView, generateTakes } from "./sprite-studio-generate.mjs";
import { defaultImportFn, driveTakes } from "./sprite-studio-generate-run.mjs";
import { assertId } from "./sprite-studio-ids.mjs";
import { runPaid } from "./sprite-studio-paid-work.mjs";
import { assertTakeId } from "./sprite-studio-paths.mjs";
import { cancelTake } from "./sprite-studio-take-cancel.mjs";
import {
  drivableTakes,
  planTakes,
  providerForTake,
  realProviderCtx,
  TAKE_FIELDS,
  takeDeps,
  takeOpts,
} from "./sprite-studio-take-plan.mjs";
import { readTakeJob } from "./sprite-studio-take-run.mjs";

const reads = (m) => m === "GET" || m === "HEAD";

/**
 * Picker dispatch entry. Owns POST generate, GET job/<c>/<a>/<t> and POST job/<c>/<a>/<t>/cancel;
 * declines everything else. (The `job/` prefix is already in PICKER_PATHS, so every job path — the
 * GET and the cancel POST alike — reaches here behind checkRequest.)
 */
export async function route(req, res, ctx, { method, segs }) {
  if (segs.length === 1 && segs[0] === "generate" && method === "POST")
    return generateRoute(req, res, ctx);
  if (segs.length === 4 && segs[0] === "job" && reads(method))
    return jobRoute(res, ctx, segs[1], segs[2], segs[3]);
  if (segs.length === 5 && segs[0] === "job" && segs[4] === "cancel" && method === "POST")
    return cancelRoute(req, res, ctx, segs[1], segs[2], segs[3]);
  return false;
}

async function generateRoute(req, res, ctx) {
  // The key is read first — a submission with no replay-safe identity is refused before the body is
  // parsed or acted on. (requireIdempotencyKey is the image surface's, one shape for the whole store.)
  if (!requireApprovals(res, ctx)) return true;
  ctx.paidWork?.open(); // a closing host refuses before it asks for an approval
  const idempotencyKey = requireIdempotencyKey(req.headers);
  const body = requireObject(await readJsonBody(req));
  onlyFields(body, TAKE_FIELDS);
  // Every pre-reservation refusal (subject, model, mode, key, start frame) and the quote live in
  // sprite-studio-take-plan.mjs, shared with the playdreams server's take actions.
  const plan = planTakes(ctx, body);
  // The tab's edit target, when it names a linked checkout, is where the finished takes are
  // auto-selected (§9.6); resolved before the approval, so a vanished one spends nothing.
  const checkout = jobCheckout(ctx.root, requestTarget(req, ctx));
  const key = await approvedKey(req, res, ctx, {
    name: "sprite_studio_take_generate",
    opArgs: plan.opArgs,
    quote: plan.quote,
    idempotencyKey,
  });
  if (!key) return true;
  const operationId = `op_${randomUUID().replace(/-/g, "")}`;
  const submit = () =>
    (ctx.deps?.generateTakes ?? generateTakes)(
      ctx.root,
      takeOpts({ ...ctx, caps: ctx.caps ?? spendCaps(ctx.repoRoot ?? ".", process.env) }, plan, {
        idempotencyKey: key,
        operationId,
        approved: true, // approvedKey answered only after the artist's approval
        checkout,
      }),
      takeDeps(ctx, plan),
    );
  const out = await runPaid(ctx.paidWork, `video for ${plan.characterId}/${plan.actionId}`, submit);

  // Background: advance every take still in flight to a terminal state. Fire-and-forget — the page
  // polls GET job. `autoDrive:false` lets a test drive the loop itself with an injected clock.
  const drivable = drivableTakes(plan, out);
  if (drivable.length && ctx.deps?.autoDrive !== false)
    driveTakes(
      ctx.root,
      drivable,
      {
        provider: plan.provider,
        ctx: plan.providerCtx,
        importFn: ctx.deps?.importFn ?? defaultImportFn,
      },
      { paid: ctx.paidWork, ...ctx.deps?.driveOpts },
    ).catch((e) => console.error(`[sprite-studio] driveTakes: ${e.message}`));

  sendJson(res, 202, { ok: true, ...out });
  return true;
}

function jobRoute(res, ctx, characterId, actionId, takeId) {
  assertId(characterId, "characterId");
  assertId(actionId, "actionId");
  assertTakeId(takeId);
  // readTakeJob throws NOT_FOUND (404) for a take with no job record. The four billing numbers
  // travel together, never collapsed — the in-flight UI reads jobState + progress + each figure.
  const rec = readTakeJob(ctx.root, { characterId, actionId, takeId });
  sendJson(res, 200, { ok: true, ...billingView(takeId, rec) });
  return true;
}

// Best-effort cancel of an in-flight take. The reply is HONEST about what the provider confirmed
// (`providerConfirmed`); the money rule lives in cancelTake — a confirmed no-charge releases, and
// anything unconfirmed keeps the reservation with billingStatus `unknown` (never a zero). An unknown
// take is a NOT_FOUND (404) from readJobRecord, caught by the picker dispatcher. Destructive
// (the registry's art_cancel): the page key or a confirmed card, never the link token alone.
async function cancelRoute(req, res, ctx, characterId, actionId, takeId) {
  assertId(characterId, "characterId");
  assertId(actionId, "actionId");
  assertTakeId(takeId);
  if (!requireConfirm(res, ctx)) return true;
  const provider = providerForTake(ctx, { characterId, actionId, takeId });
  const opArgs = { characterId, actionId, takeId };
  if (!(await confirmDestructive(req, res, ctx, { name: "art_cancel", opArgs }))) return true;
  const providerCtx = ctx.deps?.providerCtx ?? realProviderCtx(ctx, provider);
  const out = await (ctx.deps?.cancelTake ?? cancelTake)(
    ctx.root,
    { characterId, actionId, takeId },
    { provider, ctx: providerCtx, iso: ctx.now },
  );
  sendJson(res, 200, out);
  return true;
}
