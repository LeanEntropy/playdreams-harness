// The take request a paid take generation buys, validated and priced BEFORE the ledger is touched:
// shared by the picker's POST generate route (sprite-studio-api-generate.mjs) and the playdreams
// server's art_generate_take / art_retake actions, so both refuse the same bodies with the same
// codes and price them the same way. Nothing here reserves, spawns or writes. `ctx` is the Sprite
// Studio context: { root, cfg, deps? } (deps.provider / deps.providerCtx are the scenario seams).
import { requireString } from "./sprite-studio-api-http.mjs";
import { MAX_PROMPT } from "./sprite-studio-api-image-body.mjs";
import {
  buildTakeRequest,
  defaultModelId,
  MAX_TAKES,
  offerFor,
  requestDigest,
} from "./sprite-studio-generate-request.mjs";
import { assertId, StoreError } from "./sprite-studio-ids.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { FRAME_FIELDS, takeConditioning } from "./sprite-studio-take-frames.mjs";
import { readTakeJob } from "./sprite-studio-take-run.mjs";
import { findAction } from "./sprite-studio-takes.mjs";
import {
  listProviders,
  providerCtxFor,
  providerForModel,
  providerForRecord,
} from "./video-providers/index.mjs";
import { retiredModel } from "./video-providers/retired-models.mjs";
import { resolveWanProvider, wanModelForProvider } from "./video-providers/wan-select.mjs";
import { readWanProviderSetting } from "./video-settings.mjs";

// Which take states are still worth handing the background poller (fresh submits and, on a replay,
// takes a dead first process left in flight).
export const POLLABLE = new Set(["submitting", "submitted", "running", "downloading"]);
export const TAKE_FIELDS = [
  "characterId",
  "actionId",
  "prompt",
  "model",
  "provider",
  "durationSec",
  "aspectRatio",
  "count",
  ...FRAME_FIELDS,
];

/** The transport ctx for a real adapter, from server config. A scenario injects its own. */
export const realProviderCtx = (ctx, provider) =>
  providerCtxFor(provider?.info?.providerId, ctx.cfg);

/** The provider that owns a take, from the model its stored request names. */
export function providerForTake(ctx, ids) {
  if (ctx.deps?.provider) return ctx.deps.provider;
  return providerForRecord(readTakeJob(ctx.root, ids).request?.modelId);
}

function requireDuration(body, offer) {
  const v = body.durationSec;
  if (!Number.isInteger(v) || !offer.durations.has(v))
    throw new StoreError(
      "BAD_FIELD",
      `durationSec must be one of ${[...offer.durations].sort((a, b) => a - b).join(" | ")}`,
    );
  return v;
}

function requireAspect(body, offer) {
  const v = body.aspectRatio;
  if (typeof v !== "string" || !offer.aspects.has(v))
    throw new StoreError(
      "BAD_FIELD",
      `aspectRatio must be one of ${[...offer.aspects].join(" | ")}`,
    );
  return v;
}

// M5 — the offer's durations/aspects are FLATTENED sets, so requireDuration/requireAspect pass a
// combination that is off the mode TABLE (a duration valid for one aspect but not this one). Validate
// the exact (durationSec, resolution, aspectRatio) tuple against the model's own modes and 400 BEFORE
// reserve — otherwise estimateCost throws OFF_TABLE_MODE later and surfaces as a 500, post-checks.
function requireOfferedMode(offer, tuple) {
  const mode = (offer.model.modes ?? []).find(
    (m) =>
      m.durationSec === tuple.durationSec &&
      m.resolution === tuple.resolution &&
      m.aspectRatio === tuple.aspectRatio,
  );
  if (!mode)
    throw new StoreError(
      "BAD_FIELD",
      `(${tuple.durationSec}s, ${tuple.resolution}, ${tuple.aspectRatio}) is not one of this model's offerable modes`,
    );
  return mode;
}

function requireCount(body) {
  const v = body.count;
  if (v === undefined) return 1;
  if (!Number.isInteger(v) || v < 1 || v > MAX_TAKES)
    throw new StoreError("BAD_FIELD", `count must be an integer between 1 and ${MAX_TAKES}`);
  return v;
}

/**
 * The model a take body buys. An explicit `provider` (runcomfy | dashscope) names that host's Wan
 * 2.2; an explicit `model` wins otherwise; with neither, the default is Wan 2.2 on the provider
 * wan-select.mjs resolves from the keys present and the project's video.wanProvider setting.
 */
export function chooseModel(ctx, body) {
  if (ctx.deps?.provider)
    return body.model === undefined ? defaultModelId(ctx.deps.provider) : body.model;
  if (body.provider !== undefined) {
    try {
      return wanModelForProvider(body.provider, body.model);
    } catch (e) {
      throw new StoreError("BAD_FIELD", e.message);
    }
  }
  if (body.model !== undefined) return body.model;
  const setting = ctx.repoRoot ? readWanProviderSetting(ctx.repoRoot) : null;
  return resolveWanProvider({ secretsPresent: ctx.cfg?.secretsPresent, setting }).modelId;
}

/** The model's offer and its mode tuple, from a body (no store read): the pricing half. */
export function takeOffer(ctx, body) {
  // The provider follows the chosen model (Omni, Wan 2.2, ...); no model means the registry default.
  const model = chooseModel(ctx, body);
  const provider = ctx.deps?.provider ?? providerForModel(model);
  const gone = provider ? null : retiredModel(model);
  if (gone)
    throw new StoreError(
      "MODEL_RETIRED",
      `${gone.gone}. Use ${gone.replacementLabel} (${gone.replacement}) or leave the model out for Wan 2.2.`,
    );
  const offer = provider ? offerFor(provider, model) : null;
  if (!offer)
    throw new StoreError(
      "BAD_FIELD",
      `model must be one of ${(ctx.deps?.provider ? [ctx.deps.provider.info] : listProviders())
        .flatMap((i) => i.models ?? [])
        .map((m) => m.id)
        .join(" | ")}`,
    );
  const durationSec = requireDuration(body, offer);
  // Defaults are the model's own first mode: Omni 720p/16:9, Wan 480p/source (the start image's shape).
  const first = offer.model.modes?.[0] ?? {};
  const aspectRatio =
    body.aspectRatio === undefined ? first.aspectRatio : requireAspect(body, offer);
  const resolution = first.resolution;
  // The exact tuple, not the three fields independently — an off-table combination is a 400 pre-reserve.
  requireOfferedMode(offer, { durationSec, resolution, aspectRatio });
  return {
    provider,
    offer,
    model,
    durationSec,
    aspectRatio,
    resolution,
    count: requireCount(body),
  };
}

/** The batch's reserved upper bound: the per-take bound times count, as generateTakes reserves. */
export function takeQuote(o, prompt = "", cond = {}) {
  const perTake = o.provider.estimateCost(
    buildTakeRequest({
      modelId: o.model,
      prompt,
      durationSec: o.durationSec,
      aspectRatio: o.aspectRatio,
      resolution: o.resolution,
      ...cond,
    }),
  ).upperBoundUsd;
  return { usd: perTake * o.count, model: o.model, count: o.count };
}

/**
 * The whole pre-reservation plan of one take batch: the subject and action exist, the model and
 * its mode are offered, a key is configured, the start frame resolves. → { ids, offer fields,
 * prompt, providerCtx, cond, opArgs, digest, quote }. Throws StoreError (a plain HTTP refusal).
 */
export function planTakes(ctx, body) {
  const characterId = assertId(body.characterId, "characterId");
  const actionId = assertId(body.actionId, "actionId");
  const prompt = requireString(body, "prompt", { max: MAX_PROMPT });
  // Fail-fast: the subject and action must exist BEFORE the ledger is touched.
  findAction(readCharacter(ctx.root, characterId), actionId);
  const o = takeOffer(ctx, body);
  const providerCtx = ctx.deps?.providerCtx ?? realProviderCtx(ctx, o.provider);
  // NO_BACKEND before the reservation, exactly like the image route: a box with no key never
  // allocates ids or holds a share of the cap. An injected provider (a scenario stub) is trusted.
  if (!ctx.deps?.provider && !providerCtx.apiKey) {
    const env = o.provider.info?.credentials?.[0]?.env ?? "an API key";
    throw new StoreError(
      "NO_BACKEND",
      `${o.offer.model.label ?? o.model} needs ${env} — it is not set in the project .env or publisher env file`,
    );
  }
  // The start frame (an explicit pick, else the primary reference) and an end frame where the
  // model takes one; explicit picks are frozen blobs, and their hashes join the digest.
  const cond = takeConditioning(ctx, characterId, o.offer.model, body);
  const { model, durationSec, aspectRatio, count } = o;
  const opArgs = {
    characterId,
    actionId,
    model,
    durationSec,
    aspectRatio,
    count,
    prompt,
    ...(cond.startImageId ? { startImageId: cond.startImageId } : {}),
    ...(cond.conditioningRefs
      ? { frames: cond.conditioningRefs.map((r) => `${r.role}:${r.sha256}`) }
      : {}),
  };
  return {
    ...o,
    characterId,
    actionId,
    prompt,
    providerCtx,
    cond,
    opArgs,
    digest: requestDigest(opArgs),
    quote: takeQuote(o, prompt, cond),
  };
}

/** generateTakes' opts for a plan, reserved under `idempotencyKey`. */
// `checkout`: the generating call's linked checkout ({ checkoutId, root }, jobCheckout), frozen into
// each take's job record so the finished take is auto-selected there, never in main (§9.6).
export const takeOpts = (
  ctx,
  p,
  { idempotencyKey, operationId, actor, approved = false, checkout },
) => ({
  characterId: p.characterId,
  actionId: p.actionId,
  model: p.model,
  prompt: p.prompt,
  durationSec: p.durationSec,
  aspectRatio: p.aspectRatio,
  resolution: p.resolution,
  conditioning: p.cond.conditioning,
  conditioningImages: p.cond.conditioningImages,
  ...(p.cond.conditioningRefs ? { conditioningRefs: p.cond.conditioningRefs } : {}),
  count: p.count,
  operationId,
  idempotencyKey,
  requestDigest: p.digest,
  runStartedAt: ctx.runStartedAt,
  caps: ctx.caps,
  approved,
  now: ctx.now,
  ...(actor ? { actor } : {}),
  ...(checkout ? { checkout } : {}),
});

/** generateTakes' deps for a plan. */
export const takeDeps = (ctx, p) => ({
  provider: p.provider,
  ctx: p.providerCtx,
  beginLease: ctx.deps?.beginLease,
  leaseTtlMs: ctx.deps?.leaseTtlMs,
  paid: ctx.paidWork,
});

/** The takes of a generateTakes result still in flight, for driveTakes. */
export const drivableTakes = (p, out) =>
  (out.results ?? [])
    .filter((r) => POLLABLE.has(r.jobState))
    .map((r) => ({ characterId: p.characterId, actionId: p.actionId, takeId: r.takeId }));
