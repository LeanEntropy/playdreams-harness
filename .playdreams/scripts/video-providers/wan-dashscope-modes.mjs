// Wan 2.2 image-to-video on Alibaba Cloud Model Studio (DashScope): the pure surface — model/mode
// table, request validation and the pricing authority. The DashScope twin of wan-modes.mjs (the
// same open model served by RunComfy); the adapter is wan-dashscope.mjs. No network, no fs.
//
// Facts (checked 2026-11-17):
//   https://www.alibabacloud.com/help/en/model-studio/legacy-image-to-video-api-reference/
//   - model wan2.2-i2v-plus: resolution 480P or 1080P (default 1080P, so the harness always sends
//     it), duration fixed at 5 s; prompt at most 800 characters, negative prompt at most 500;
//     img_url a public URL or a base64 data URI; JPEG/PNG (no alpha channel)/BMP/WEBP, each side
//     240-8000 px, at most 10 MB; prompt_extend defaults to true; watermark defaults to false.
//   - wan2.2-i2v-flash also exists (480P/720P); not offered here.
//   https://www.alibabacloud.com/help/en/model-studio/model-pricing
//   - wan2.2-i2v-plus 480P: $0.02/s in Singapore, $0.02007/s in Beijing. A 5 s clip is $0.10 /
//     $0.10035, so the reserved bound is the higher, rounded up.
//   - Checked again 2026-12-25, section "Wanx-I2V based on first frame", whose tables for Singapore
//     and Beijing list wan2.2-i2v-plus: "Input is not billed; output is billed based on the seconds
//     of video successfully generated. [...] failed requests do not incur fees".
import { ProviderError as BaseProviderError } from "./provider-error.mjs";
import { MAX_NEGATIVE_CHARS, MAX_PROMPT_CHARS, SOURCE_ASPECT } from "./wan-modes.mjs";

export const DASHSCOPE_WAN_MODEL_ID = "wan2.2-i2v-plus";
export const DASHSCOPE_PROVIDER_ID = "dashscope";

export class ProviderError extends BaseProviderError {
  constructor(code, message, extra = {}) {
    super(code, message, extra);
    this.providerId = DASHSCOPE_PROVIDER_ID;
  }
}

const MODES = [{ durationSec: 5, resolution: "480p", aspectRatio: SOURCE_ASPECT, usd: 0.101 }];

export const info = {
  providerId: DASHSCOPE_PROVIDER_ID,
  canCancel: false, // no cancel is documented
  jobLifeMs: 48 * 60 * 60_000, // a task is known for 24 h, and its video for 24 h after that
  models: [
    {
      id: DASHSCOPE_WAN_MODEL_ID,
      label: "Wan 2.2 (Alibaba Cloud)",
      family: "wan-2.2",
      // The API reference documents 30 fps MP4 for its Wan models.
      nativeFps: 30,
      modes: MODES,
      conditioning: ["start"],
      supports: { nativeLoop: false, alpha: false, negativePrompt: true, seed: true },
      // Alibaba, for this model: "failed requests do not incur fees" (above).
      billedOn: "success",
    },
  ],
  credentials: [{ env: "DASHSCOPE_API_KEY", required: true }],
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

// Pure. First failure wins. Same shape as wan-modes.mjs validateRequest.
export function validateRequest(req) {
  if (!req || typeof req.prompt !== "string" || req.prompt.trim() === "")
    return fail("MISSING_PROMPT", "a prompt is required", "prompt");
  if (req.prompt.trimEnd().length > MAX_PROMPT_CHARS + 1)
    return fail(
      "PROMPT_TOO_LONG",
      `Wan 2.2 on Alibaba Cloud takes at most 800 characters (this one, with the magenta suffix, is ${req.prompt.trimEnd().length})`,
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
      `conditioning "${req.conditioning}" is not supported: Wan 2.2 takes a start frame only`,
      "conditioning",
    );
  const imgs = req.conditioningImages ?? {};
  if (!imgs.start)
    return fail("MISSING_CONDITIONING_IMAGE", "Wan 2.2 needs a start frame", "conditioningImages");
  if (imgs.end)
    return fail("UNSUPPORTED_CONDITIONING", "Wan 2.2 has no end-frame input", "conditioningImages");
  if (req.nativeLoop === true)
    return fail("UNSUPPORTED_FIELD", "this model has no native loop", "nativeLoop");
  if (req.seed !== undefined && !(Number.isInteger(req.seed) && req.seed >= 0))
    return fail("UNSUPPORTED_FIELD", "seed must be a non-negative integer", "seed");
  if (typeof req.negativePrompt === "string" && req.negativePrompt.length > MAX_NEGATIVE_CHARS)
    return fail(
      "UNSUPPORTED_FIELD",
      "negative prompt is limited to 500 characters",
      "negativePrompt",
    );
  return { ok: true };
}

// Pure. The SOLE DashScope Wan pricing authority; an unpriceable request throws, never zero.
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
