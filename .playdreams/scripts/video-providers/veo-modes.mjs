// Veo's pure surface: the model/mode table, request validation and the pricing authority. No
// network, no filesystem, no side effects — split from veo.mjs only to keep each file under the
// line cap; veo.mjs re-exports all of it, so the §5.4 contract is still one import. The mode table
// is the ONE source of truth for what is offerable and what it costs: the UI greys its controls off
// `info.models[].modes` and `conditioning`, never a hardcoded model id, and estimateCost prices off
// the same table, so a model gaining a mode changes both for free.

// A typed error for every path that must fail loudly rather than resolve to a silent zero-spend or
// a fabricated success. code is machine-readable; httpStatus/retryable annotate provider failures.
export class ProviderError extends Error {
  constructor(code, message, { field, httpStatus, retryable } = {}) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
    this.providerId = "google";
    if (field !== undefined) this.field = field;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
    if (retryable !== undefined) this.retryable = retryable;
  }
}

// A per-duration USD price applies to both aspect ratios (Veo bills per second of output, not by
// framing). Built once, so 16:9 and 9:16 can never drift apart. Veo 3.1 documents 4/6/8s outputs
// only (no 5s) — https://ai.google.dev/gemini-api/docs/video.
const DURATIONS_USD = [
  [4, 0.4],
  [6, 0.6],
  [8, 0.8],
];
const MODES = ["16:9", "9:16"].flatMap((aspectRatio) =>
  DURATIONS_USD.map(([durationSec, usd]) => ({
    durationSec,
    resolution: "720p",
    aspectRatio,
    usd,
  })),
);

export const info = {
  providerId: "google",
  models: [
    {
      // The Gemini API's documented Veo 3.1 fast model code (the OpenAI-compat /videos `model`).
      id: "veo-3.1-fast-generate-preview",
      label: "Veo 3.1 Fast",
      nativeFps: 24,
      // Combinations, not independent lists: only these tuples are offerable.
      modes: MODES,
      conditioning: ["start", "start+end"], // enumerated modes, not booleans
      supports: { nativeLoop: false, alpha: false, negativePrompt: true, seed: false },
      billedOn: "success",
    },
  ],
  credentials: [{ env: "GEMINI_API_KEY", required: true }],
  enabled: true,
};

export function findModel(modelId) {
  return info.models.find((m) => m.id === modelId) ?? null;
}

export function findMode(model, req) {
  return (
    model.modes.find(
      (m) =>
        m.durationSec === req.durationSec &&
        m.resolution === req.resolution &&
        m.aspectRatio === req.aspectRatio,
    ) ?? null
  );
}

// Pure. Rejects an unsupported COMBINATION rather than ignoring a field. First failure wins so the
// UI can point at one control. Order: prompt, model, mode tuple, conditioning, images, then the
// unsupported scalar fields.
export function validateRequest(req) {
  if (!req || typeof req.prompt !== "string" || req.prompt.trim() === "")
    return { ok: false, code: "MISSING_PROMPT", message: "a prompt is required", field: "prompt" };

  const model = findModel(req.modelId);
  if (!model)
    return {
      ok: false,
      code: "UNKNOWN_MODEL",
      message: `unknown model "${req.modelId}"`,
      field: "modelId",
    };

  if (!findMode(model, req))
    return {
      ok: false,
      code: "OFF_TABLE_MODE",
      message: `${req.durationSec}s / ${req.resolution} / ${req.aspectRatio} is not one of ${model.modes.length} offerable modes`,
      field: "mode",
    };

  if (!model.conditioning.includes(req.conditioning))
    return {
      ok: false,
      code: "UNSUPPORTED_CONDITIONING",
      message: `conditioning "${req.conditioning}" is not one of ${model.conditioning.join(", ")}`,
      field: "conditioning",
    };

  const imgs = req.conditioningImages ?? {};
  const needsEnd = req.conditioning === "start+end";
  if (!imgs.start || (needsEnd && !imgs.end))
    return {
      ok: false,
      code: "MISSING_CONDITIONING_IMAGE",
      message: `conditioning "${req.conditioning}" requires ${needsEnd ? "start and end frames" : "a start frame"}`,
      field: "conditioningImages",
    };

  if (req.seed !== undefined && !model.supports.seed)
    return {
      ok: false,
      code: "UNSUPPORTED_FIELD",
      message: "this model has no seed",
      field: "seed",
    };
  if (req.nativeLoop === true && !model.supports.nativeLoop)
    return {
      ok: false,
      code: "UNSUPPORTED_FIELD",
      message: "this model has no native loop",
      field: "nativeLoop",
    };
  if (req.negativePrompt !== undefined && !model.supports.negativePrompt)
    return {
      ok: false,
      code: "UNSUPPORTED_FIELD",
      message: "this model has no negative prompt",
      field: "negativePrompt",
    };

  return { ok: true };
}

// Pure. No network. The SOLE pricing authority. Returns the mode table's UPPER BOUND — what the
// budget reserves. An unknown model or off-table mode throws rather than defaulting: a spend nobody
// can price is never recorded as zero.
export function estimateCost(req) {
  const model = findModel(req.modelId);
  if (!model) throw new ProviderError("UNKNOWN_MODEL", `unknown model "${req.modelId}"`);
  const mode = findMode(model, req);
  if (!mode)
    throw new ProviderError(
      "OFF_TABLE_MODE",
      `${req.durationSec}s / ${req.resolution} / ${req.aspectRatio} has no price in the mode table`,
    );
  return { currency: "USD", upperBoundUsd: mode.usd, basis: "mode table" };
}
