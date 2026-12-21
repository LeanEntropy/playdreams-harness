// Builds the multipart/form-data submit body for Veo's OpenAI-compatible /videos create call
// (https://ai.google.dev/gemini-api/docs/openai — the documented raw REST create is multipart:
// `-F model=… -F prompt=…`, with duration_seconds / aspect_ratio / image as extra fields). Split
// from veo.mjs only to keep each file under the line cap; it is an INTERNAL builder, not part of the
// §5.4 public surface (veo.mjs re-exports that from veo-modes.mjs, still one import).
//
// Money-adjacency: this is where the priced dimensions AND the conditioning images are put on the
// wire. Two guards live here so a paid call can never be mis-shaped: (1) the common provider-wire
// keys are STRIPPED from req.ext.google before the ext fields are spread, so ext can never set the
// model, prompt, priced dimensions or negative prompt; (2) the conditioning images validated as
// required upstream are actually ATTACHED (start as `image`, end as `last_frame`, the field names
// Veo documents), so a "start"/"start+end" request can never reach the model unconditioned. A file
// that cannot be read fails as a typed error BEFORE the network, so it costs nothing.
import { readFileSync } from "node:fs";
import { ProviderError } from "./veo-modes.mjs";

// The wire keys the core request owns outright. Stripped from ext so a provider-specific option can
// never clobber a common-schema field (model, prompt, the priced dimensions, the negative prompt) or
// smuggle in a conditioning image the validator never saw.
const RESERVED_WIRE_KEYS = [
  "model",
  "prompt",
  "aspect_ratio",
  "duration_seconds",
  "resolution",
  "negative_prompt",
  "image",
  "last_frame",
];

function imageBlob(path, field) {
  try {
    return new Blob([readFileSync(path)], { type: "image/png" });
  } catch (e) {
    throw new ProviderError(
      "CONDITIONING_UNREADABLE",
      `cannot read the ${field} conditioning image (${path}): ${e.message}`,
      { field: "conditioningImages" },
    );
  }
}

// Assemble the FormData. Called AFTER validateRequest + the magenta + credential checks, but still
// BEFORE any network call, so a throw here (e.g. an unreadable conditioning image) never spends.
export function buildSubmitForm(req) {
  const form = new FormData();

  // ext.google first, with the reserved wire keys removed — a genuine provider hint passes through,
  // a common-schema field can never be overridden.
  const ext = { ...(req.ext?.google ?? {}) };
  for (const k of RESERVED_WIRE_KEYS) delete ext[k];
  for (const [k, v] of Object.entries(ext)) {
    form.append(k, typeof v === "string" ? v : JSON.stringify(v));
  }

  // Core fields — the single source for the model, prompt and priced dimensions.
  form.append("model", req.modelId);
  form.append("prompt", String(req.prompt).trimEnd());
  form.append("aspect_ratio", req.aspectRatio);
  form.append("duration_seconds", String(req.durationSec));
  form.append("resolution", req.resolution);

  // Serialize the negative prompt EXPLICITLY from the common field, never from ext. An absent or
  // empty negative prompt sends nothing (and ext can no longer sneak one in — it was stripped).
  if (typeof req.negativePrompt === "string" && req.negativePrompt.trim() !== "") {
    form.append("negative_prompt", req.negativePrompt);
  }

  // The conditioning images the validator required. Attach them, so the paid call is actually
  // conditioned: `image` is the documented start frame; `last_frame` the end frame for start+end.
  const imgs = req.conditioningImages ?? {};
  form.append("image", imageBlob(imgs.start, "start"), "start.png");
  if (req.conditioning === "start+end") {
    form.append("last_frame", imageBlob(imgs.end, "end"), "end.png");
  }

  return form;
}
