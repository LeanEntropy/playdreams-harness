// Gemini Omni 1.2 Flash, the pure surface: the model/mode table, request validation, the pricing
// authority and the price of the usage Google reports. No network, no filesystem, no side effects.
// The mode table is the ONE source of truth for what is offerable and what it costs: the UI greys
// its controls off `info.models[].modes` and `conditioning`, and estimateCost prices off the same
// table, so a model gaining a mode changes both for free.
//
// Facts, from Google's docs (checked 2026-12-25):
//   https://aistudio.google.com/docs/omni
//   - 3 to 15 s, but 3 to 10 s with a start and an end frame; 16:9 or 9:16; 24 fps; 360p to 4K, of
//     which only 720p is offered here. No seed, no negative prompt, no transparent output, no
//     switch for the sound: sound and camera are asked for in the prompt (omni-request.mjs).
//   https://aistudio.google.com/docs/pricing
//   - per million tokens: input $1.50, video out $12, text and thinking out $9. 720p video is
//     5,792 tokens a second, so a 5 s clip is $0.3475.
//   https://aistudio.google.com/docs/billing
//   - an HTTP 4xx or 5xx answer is not billed. What a job costs that was accepted and then failed,
//     or was cancelled, is not documented, so it is booked as charged.
import { ProviderError as BaseProviderError } from "./provider-error.mjs";

export const OMNI_MODEL_ID = "gemini-omni-1.2-flash";

/** The shared typed error, labelled with this provider. */
export class ProviderError extends BaseProviderError {
  constructor(code, message, extra = {}) {
    super(code, message, extra);
    this.providerId = "google";
  }
}

const USD_PER_TOKEN = { input: 1.5e-6, video: 12e-6, text: 9e-6 };
const TOKENS_PER_SECOND_720P = 5792;
// What a clip's reservation holds for the input (at most about 1 cent) and for thinking, for which
// Google gives no figure. The recorded price is the measured one (measuredCost), whatever this says.
const EXTRAS_USD = 0.05;
const upTo = (usd, step) => Math.ceil(usd / step - 1e-9) * step;
const priceOf = (sec) =>
  Number(upTo(sec * TOKENS_PER_SECOND_720P * USD_PER_TOKEN.video + EXTRAS_USD, 0.01).toFixed(2));

const MODES = ["16:9", "9:16"].flatMap((aspectRatio) =>
  [3, 4, 5, 6, 8, 10].map((durationSec) => ({
    durationSec,
    resolution: "720p",
    aspectRatio,
    usd: priceOf(durationSec),
  })),
);

export const info = {
  providerId: "google",
  canCancel: false, // a stopped job may be charged all the same (omni.mjs cancel)
  jobLifeMs: 55 * 24 * 60 * 60_000, // Google's longest storage time; then the job is gone
  models: [
    {
      id: OMNI_MODEL_ID,
      label: "Gemini Omni 1.2 Flash",
      nativeFps: 24,
      // Combinations, not independent lists: only these tuples are offerable.
      modes: MODES,
      conditioning: ["start", "start+end"], // enumerated modes, not booleans
      supports: { nativeLoop: false, alpha: false, negativePrompt: false, seed: false },
      billedOn: "success-or-failure", // see the billing note above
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

const MAX_TOKENS = 1_000_000; // far above what any offered clip can use
const count = (v) => (Number.isInteger(v) && v >= 0 && v <= MAX_TOKENS ? v : null);

/** The tokens of one finished job that cost money, or null when Google's figures do not add up. */
export function readUsage(usage) {
  const input = count(usage?.total_input_tokens);
  const output = count(usage?.total_output_tokens);
  const thought = count(usage?.total_thought_tokens ?? 0);
  if (!input || !output || thought === null) return null;
  const parts = usage.output_tokens_by_modality;
  let text = 0; // without a split, everything is priced as video, the dearest
  if (Array.isArray(parts)) {
    const sizes = parts.map((p) => count(p?.tokens));
    if (sizes.includes(null) || sizes.reduce((a, b) => a + b, 0) > output) return null;
    text = parts.reduce((n, p, i) => (p.modality === "text" ? n + sizes[i] : n), 0);
  }
  return { input, video: output - text, text, thought };
}

// Google's figures are used only when they fit the clip that was ordered: the video tokens within 10%
// of its length, and the rest within what two pictures, the prompt and some thinking can use.
const near = (n, want) => Math.abs(n - want) <= want * 0.1;
const INPUT_RANGE = [100, 20_000];
const MAX_TEXT_TOKENS = 20_000;

function misfit(t, durationSec) {
  if (!t) return "Google reported no usable token counts";
  if (!(durationSec > 0)) return "the length of the ordered clip is not known here";
  const want = durationSec * TOKENS_PER_SECOND_720P;
  if (!near(t.video, want))
    return `Google reported ${t.video} video tokens where ${durationSec} s should be about ${want}`;
  if (t.input < INPUT_RANGE[0] || t.input > INPUT_RANGE[1])
    return `Google reported an implausible ${t.input} input tokens`;
  if (t.text + t.thought > MAX_TEXT_TOKENS)
    return `Google reported an implausible ${t.text + t.thought} text and thinking tokens`;
  return null;
}

/**
 * What a finished clip of `durationSec` cost, as { usd }, from the tokens Google reports. When they
 * do not fit the clip, usd is null (the reserved price is booked) and `note` says why.
 */
export function measuredCost(usage, durationSec) {
  const t = readUsage(usage);
  const why = misfit(t, durationSec);
  if (why) return { usd: null, note: `${why}; the reserved price is booked` };
  const usd =
    t.input * USD_PER_TOKEN.input +
    t.video * USD_PER_TOKEN.video +
    (t.text + t.thought) * USD_PER_TOKEN.text;
  return { usd: Number(upTo(usd, 1e-6).toFixed(6)) };
}
