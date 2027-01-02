// The JSON body of an Omni create call (POST /interactions,
// https://aistudio.google.com/api-reference/interactions-api). Internal to omni.mjs.
//
// Everything on the wire comes from the validated core request: there is no pass-through for
// provider options, so nothing can re-price or re-prompt a paid call. A frame that cannot be read
// fails here, before the network, so it costs nothing.
import { readFileSync } from "node:fs";
import { sniffImageFormat } from "../image-bytes.mjs";
import { decodePng } from "../png-codec.mjs";
import { encodeRgb, flattenOnKey, padToRatio } from "./frame-image.mjs";
import { ProviderError } from "./omni-modes.mjs";

const RATIO = { "16:9": 16 / 9, "9:16": 9 / 16 };
export const MAX_BODY_BYTES = 20 * 1024 * 1024; // Google's limit for one request
const MAX_LABEL = 63;

const early = (code, message, field) =>
  new ProviderError(code, message, { field, preNetwork: true });

// A PNG goes out without alpha, a cutout widened to the clip's shape. One this codec cannot decode
// (16-bit, palette) goes as it is, and so do JPEG and WebP.
function framePart(path, role, aspectRatio) {
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (e) {
    throw early(
      "CONDITIONING_UNREADABLE",
      `cannot read the ${role} conditioning image (${path}): ${e.code ?? e.message}`,
      "conditioningImages",
    );
  }
  const format = sniffImageFormat(bytes);
  if (!["png", "jpeg", "webp"].includes(format))
    throw early(
      "CONDITIONING_UNREADABLE",
      `the ${role} conditioning image is not a PNG, JPEG or WebP picture (${path})`,
      "conditioningImages",
    );
  if (format === "png")
    try {
      const png = decodePng(bytes);
      const cutout = flattenOnKey(png);
      bytes = encodeRgb(cutout ? padToRatio(png, RATIO[aspectRatio]) : png);
    } catch {}
  return { type: "image", data: bytes.toString("base64"), mime_type: `image/${format}` };
}

// Omni makes several shots and a sound track unless the prompt says otherwise. These sentences are
// added here and not to the shared suffix, which Wan uses too.
const FRAMES = {
  start: "The image is the exact first frame.",
  "start+end":
    "The first image is the exact first frame and the second image is the exact last frame.",
};
const ONE_SHOT =
  "One single continuous shot, no scene cuts, no camera movement, no zoom. No text on screen. No dialogue, no music, no sound effects.";

/** The create body. Call after validateRequest and the other local checks. */
export function buildSubmitBody(req) {
  const imgs = req.conditioningImages;
  const input = [framePart(imgs.start, "start", req.aspectRatio)];
  if (req.conditioning === "start+end") input.push(framePart(imgs.end, "end", req.aspectRatio));
  input.push({
    type: "text",
    text: `${String(req.prompt).trimEnd()}. ${FRAMES[req.conditioning]} ${ONE_SHOT}`,
  });
  // No `task`: Google's first-and-last-picture example sets none and its guide keeps the field as a
  // fallback, for when the words alone do not select the mode.
  const body = JSON.stringify({
    model: req.modelId,
    input,
    response_format: {
      type: "video",
      aspect_ratio: req.aspectRatio,
      resolution: req.resolution,
      duration: `${req.durationSec}s`,
    },
    background: true, // answers at once with the job number
    store: true, // the job number is only good for a stored job
    // Our own number, so a lost job can be found by hand in Google's log page.
    labels: { playdreams: labelOf(req.clientRequestId) },
  });
  if (Buffer.byteLength(body) > MAX_BODY_BYTES)
    throw early(
      "REQUEST_TOO_LARGE",
      `the conditioning images are too large: a request may hold ${MAX_BODY_BYTES / 1024 / 1024} MB`,
      "conditioningImages",
    );
  return body;
}

const labelOf = (id) =>
  id
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .slice(0, MAX_LABEL);
