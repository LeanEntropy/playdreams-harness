// Google Gemini (Nano Banana) request shaping and response reading for jen-generate. Pure: no I/O.
// generateContent on the configured apiBase (v1beta, jen-config.mjs), which imageConfig.background
// requires: https://aistudio.google.com/docs/image-generation?generate-content=true
import { profileFor } from "./image-model-profiles.mjs";
import { GEMINI_API_BASE } from "./jen-config.mjs";
import { perceptionPart } from "./jen-generate-perceive.mjs";
import { alphaStrategyFor, hasNativeAlpha } from "./transparency.mjs";

// Each offered size is a model's real output (Google's per-model resolution tables): Nano Banana 3
// renders 2:3 at 832x1248 / 1664x2496, Nano Banana 2.1, 2 and Pro at 848x1264.
export const SIZE_TO_GEMINI = {
  "1024x1024": { aspectRatio: "1:1", imageSize: "1K" },
  "832x1248": { aspectRatio: "2:3", imageSize: "1K" },
  "1248x832": { aspectRatio: "3:2", imageSize: "1K" },
  "848x1264": { aspectRatio: "2:3", imageSize: "1K" },
  "1264x848": { aspectRatio: "3:2", imageSize: "1K" },
  "2048x2048": { aspectRatio: "1:1", imageSize: "2K" },
  "1664x2496": { aspectRatio: "2:3", imageSize: "2K" },
  "2496x1664": { aspectRatio: "3:2", imageSize: "2K" },
};
const DEFAULT_SIZE = { aspectRatio: "1:1", imageSize: "1K" };

// A native-alpha model gets an EXPLICIT background on every request: omitted means AUTO, which can
// return alpha (from a transparent input, say) on a request the pipeline treats as opaque.
const backgroundFor = (req) =>
  hasNativeAlpha(req) ? (alphaStrategyFor(req) === "native" ? "TRANSPARENT" : "OPAQUE") : null;

function sizeFor(req) {
  const p = profileFor(req.model);
  if (p && req.size != null && !p.sizes.includes(req.size))
    throw new Error(`${p.id} does not take size ${req.size}; use ${p.sizes.join(" | ")}`);
  return SIZE_TO_GEMINI[req.size] ?? DEFAULT_SIZE;
}

/**
 * A generic size label (the shared 1024x1536 / 1536x1024 portrait and landscape choices) as the
 * model's own size of the same aspect ratio, smallest first. A size the profile lists, an unknown
 * model, or a size with no same-aspect match passes through unchanged (and is refused later).
 */
export function googleSizeFor(model, size) {
  const p = profileFor(model);
  if (!p || size == null || p.sizes.includes(size)) return size;
  const [w, h] = String(size).split("x").map(Number);
  if (!(w > 0 && h > 0)) return size;
  const near = (s) => {
    const [sw, sh] = s.split("x").map(Number);
    return Math.abs(sw / sh / (w / h) - 1) < 0.02;
  };
  return p.sizes.find(near) ?? size;
}

/** The generateContent request for `req` (prompt already composed). */
export function shapeGeminiRequest(req) {
  if (req.perception) return perceptionRequest(req);
  const sz = sizeFor(req);
  const background = backgroundFor(req);
  const parts = [
    { text: req.prompt },
    ...(req.refs ?? []).map((r) => ({ inline_data: { mime_type: r.mimeType, data: r.base64 } })),
  ];
  const imageConfig = { aspectRatio: sz.aspectRatio, imageSize: sz.imageSize };
  if (background) imageConfig.background = background;
  // Unset, Nano Banana 3 returns opaque images as JPEG; the pipeline grades and ships PNG.
  const responseFormat = background ? { responseFormat: { image: { mimeType: "IMAGE_PNG" } } } : {};
  return {
    url: `${req.apiBase ?? GEMINI_API_BASE}/models/${req.model}:generateContent`,
    body: {
      contents: [{ parts }],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig, ...responseFormat },
    },
    headers: { "x-goog-api-key": req.apiKey ?? "", "Content-Type": "application/json" },
  };
}

/**
 * A perception request: the template verbatim, the prepared input as the only image part, the
 * transform's ratio and tier, opaque PNG, image-only output and the thinking level (uppercase).
 * No maxOutputTokens and no thinkingBudget: neither caps billed output on Nano Banana 3.
 */
function perceptionRequest(req) {
  const { transform: t, thinking } = req.perception;
  const ref = req.refs?.[0];
  return {
    url: `${req.apiBase ?? GEMINI_API_BASE}/models/${req.model}:generateContent`,
    body: {
      contents: [
        {
          parts: [
            { text: req.prompt },
            { inline_data: { mime_type: "image/png", data: ref?.base64 } },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ["IMAGE"],
        imageConfig: { aspectRatio: t.ratio, imageSize: t.tier, background: "OPAQUE" },
        responseFormat: { image: { mimeType: "IMAGE_PNG" } },
        thinkingConfig: { thinkingLevel: thinking },
      },
    },
    headers: { "x-goog-api-key": req.apiKey ?? "", "Content-Type": "application/json" },
  };
}

const imageData = (p) => p?.inline_data?.data ?? p?.inlineData?.data;

/**
 * The final image of a response: the last non-thought image part. Null data when there is none.
 * A perception response (`perception` given) is checked strictly instead (jen-generate-perceive).
 */
export function geminiImagePart(json, perception) {
  if (perception) return perceptionPart(json, perception);
  const parts = json?.candidates?.[0]?.content?.parts ?? [];
  const images = parts.filter((p) => imageData(p) && p.thought !== true);
  const text = parts.find((p) => p.text && p.thought !== true)?.text ?? "";
  const last = images.at(-1);
  const part = last?.inline_data ?? last?.inlineData;
  const mimeType = part?.mime_type ?? part?.mimeType;
  return { data: imageData(last) ?? null, text, ...(mimeType ? { mimeType } : {}) };
}
