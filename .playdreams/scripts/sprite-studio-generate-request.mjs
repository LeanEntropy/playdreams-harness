// Building the video-take provider request, and the offer/pricing helpers the generate endpoint and
// its batch lifecycle both read. PURE: no store, no network. The magenta background suffix is FORCED
// here (spec §5.4) exactly as the image side forces its background — a clip can never be spent on
// with an unmattable ground. The offerable vocabulary is DERIVED from the provider's own mode table,
// never a hardcoded id (mirrors the image body's derive-from-registry rule), so a model gaining a
// mode is postable with no edit here.
import { createHash } from "node:crypto";
import { appendMagentaSuffix } from "./video-providers/prompt-suffix.mjs";

export const DEFAULT_RESOLUTION = "720p";
export const DEFAULT_ASPECT = "16:9";
// A generate reserves its WORST CASE for the whole batch up front, and a video second costs orders
// of magnitude more than an image, so the batch bound is small: anything larger is a second request,
// which is a second chance for the cap to speak.
export const MAX_TAKES = 4;

/**
 * The offerable model, durations, aspect ratios and resolutions for a provider, DERIVED from
 * info.models[].modes. Returns null when the model id is not offered by this provider.
 */
export function offerFor(provider, modelId) {
  const model = (provider?.info?.models ?? []).find((m) => m.id === modelId);
  if (!model) return null;
  const durations = new Set();
  const aspects = new Set();
  const resolutions = new Set();
  for (const mode of model.modes ?? []) {
    durations.add(mode.durationSec);
    aspects.add(mode.aspectRatio);
    resolutions.add(mode.resolution);
  }
  return { model, durations, aspects, resolutions };
}

/** The provider's advertised default model — its first offered model, or null. */
export function defaultModelId(provider) {
  return provider?.info?.models?.[0]?.id ?? null;
}

/**
 * The provider request for ONE take. The magenta suffix is appended and is not editable (the append
 * is idempotent). `clientRequestId` — the provider idempotency key, UNIQUE per paid POST — is added
 * by the caller per take; conditioning is passed through only when present, so pricing (which needs
 * only the mode tuple) works without it.
 */
export function buildTakeRequest({
  modelId,
  prompt,
  durationSec,
  aspectRatio = DEFAULT_ASPECT,
  resolution = DEFAULT_RESOLUTION,
  conditioning,
  conditioningImages,
  clientRequestId,
}) {
  const req = {
    modelId,
    prompt: appendMagentaSuffix(prompt),
    durationSec,
    resolution,
    aspectRatio,
  };
  if (conditioning !== undefined) req.conditioning = conditioning;
  if (conditioningImages !== undefined) req.conditioningImages = conditioningImages;
  if (clientRequestId !== undefined) req.clientRequestId = clientRequestId;
  return req;
}

export const promptSha256 = (prompt) => createHash("sha256").update(String(prompt)).digest("hex");

/**
 * The idempotency fingerprint of one submission, over the PARSED fields that change what is bought
 * or its price — key order and an omitted default that another body states explicitly fingerprint
 * the same (the image body's requestDigest rule, applied to the money surface).
 */
export function requestDigest(fields) {
  const canonical = Object.keys(fields)
    .sort()
    .map((k) => [k, fields[k] ?? null]);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
