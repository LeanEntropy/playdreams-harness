// Wan 2.2 image-to-video's pure surface: the model/mode table, request validation and the pricing
// authority — the Wan analogue of veo-modes.mjs, re-exported by wan.mjs so the §5.4 contract is one
// import. No network, no filesystem, no side effects.
//
// Facts, from the RunComfy Model API (https://www.runcomfy.com/models/wan-ai/wan-2-2/api, catalogue
// GET /v1/models, checked 2026-10-17) and eleven paid clips a field project booked at $0.13 each
// (2026-10-17):
//   - duration is 5 s only; resolutions 480P ($0.026/s) and 1080P ($0.09/s) — a 480P clip is $0.13.
//   - the start frame is the ONLY conditioning image: there is no end/last-frame input.
//   - there is no aspect-ratio field: the clip follows the start image's framing (not locked to 16:9).
//   - output measured at 30 fps, 150 frames per 5 s clip.
//   - the prompt must be under 800 characters, the negative prompt at most 500.
import { ProviderError as BaseProviderError } from "./veo-modes.mjs";

export const WAN_MODEL_ID = "wan-ai/wan-2-2/image-to-video";
// The mode tuple's aspect value for "whatever the start image is". Wan has no aspect field.
export const SOURCE_ASPECT = "source";
export const MAX_PROMPT_CHARS = 799;
export const MAX_NEGATIVE_CHARS = 500;

// Same typed error as Veo's, labelled with this provider. `preNetwork` marks a refusal that provably
// happened before any fetch, so the take lifecycle may release its reservation (take-submit.mjs).
export class ProviderError extends BaseProviderError {
  constructor(code, message, extra = {}) {
    super(code, message, extra);
    this.providerId = "runcomfy";
    if (extra.preNetwork === true) this.preNetwork = true;
  }
}

// Only 480p is offered: it is the measured, cited price. 1080p ($0.45 / clip) is one more row here
// plus a resolution control on the generate route.
const MODES = [{ durationSec: 5, resolution: "480p", aspectRatio: SOURCE_ASPECT, usd: 0.13 }];

export const info = {
  providerId: "runcomfy",
  models: [
    {
      id: WAN_MODEL_ID,
      label: "Wan 2.2 (RunComfy)",
      nativeFps: 30,
      modes: MODES,
      conditioning: ["start"],
      supports: { nativeLoop: false, alpha: false, negativePrompt: true, seed: true },
      // RunComfy does not document whether a FAILED request bills, so a failure is booked charged at
      // the reserved bound (wan.mjs billingFor) — never a no-charge, never an open unknown.
      billedOn: "success-or-failure",
    },
  ],
  credentials: [{ env: "RUNCOMFY_TOKEN", required: true }],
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

const fail = (code, message, field) => ({ ok: false, code, message, field });

// Pure. First failure wins. Rejects what Wan cannot do rather than dropping it on the wire.
export function validateRequest(req) {
  if (!req || typeof req.prompt !== "string" || req.prompt.trim() === "")
    return fail("MISSING_PROMPT", "a prompt is required", "prompt");
  if (req.prompt.trimEnd().length > MAX_PROMPT_CHARS)
    return fail(
      "PROMPT_TOO_LONG",
      `Wan 2.2 takes a prompt under 800 characters (this one, with the magenta suffix, is ${req.prompt.trimEnd().length})`,
      "prompt",
    );
  const model = findModel(req.modelId);
  if (!model) return fail("UNKNOWN_MODEL", `unknown model "${req.modelId}"`, "modelId");
  if (!findMode(model, req))
    return fail(
      "OFF_TABLE_MODE",
      `${req.durationSec}s / ${req.resolution} / ${req.aspectRatio} is not an offerable Wan 2.2 mode (5s / 480p / source)`,
      "mode",
    );
  if (!model.conditioning.includes(req.conditioning))
    return fail(
      "UNSUPPORTED_CONDITIONING",
      `conditioning "${req.conditioning}" is not supported: Wan 2.2 on RunComfy takes a start frame only (no end frame)`,
      "conditioning",
    );
  const imgs = req.conditioningImages ?? {};
  if (!imgs.start)
    return fail("MISSING_CONDITIONING_IMAGE", "Wan 2.2 needs a start frame", "conditioningImages");
  if (imgs.end)
    return fail(
      "UNSUPPORTED_CONDITIONING",
      "Wan 2.2 on RunComfy has no end-frame input",
      "conditioningImages",
    );
  if (req.nativeLoop === true)
    return fail("UNSUPPORTED_FIELD", "this model has no native loop", "nativeLoop");
  if (req.seed !== undefined && !Number.isInteger(req.seed))
    return fail("UNSUPPORTED_FIELD", "seed must be an integer", "seed");
  if (typeof req.negativePrompt === "string" && req.negativePrompt.length > MAX_NEGATIVE_CHARS)
    return fail(
      "UNSUPPORTED_FIELD",
      "negative prompt is limited to 500 characters",
      "negativePrompt",
    );
  return { ok: true };
}

// Pure. The SOLE Wan pricing authority. An unknown model or off-table mode throws: a spend nobody
// can price is never recorded as zero.
export function estimateCost(req) {
  const model = findModel(req.modelId);
  if (!model) throw new ProviderError("UNKNOWN_MODEL", `unknown model "${req.modelId}"`);
  const mode = findMode(model, req);
  if (!mode)
    throw new ProviderError(
      "OFF_TABLE_MODE",
      `${req.durationSec}s / ${req.resolution} / ${req.aspectRatio} has no price in the Wan mode table`,
    );
  return { currency: "USD", upperBoundUsd: mode.usd, basis: "mode table" };
}
