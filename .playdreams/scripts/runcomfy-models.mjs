// RunComfy reference/edit model registry: which RunComfy model ids take reference images, under
// which body field, how many, and how the request body is shaped. Read by jen-generate.mjs
// (shapeRequest / assertLiveReady) and jen-generate-cli.mjs (which refs to keep).
//
// Source: the model API pages on runcomfy.com (checked 2026-10-23):
//   blackforestlabs/flux-3/image-edit — POST /v1/models/blackforestlabs/flux-3/image-edit,
//     required `images` (1-10 image_uri strings) + `prompt`; `aspect_ratio` (auto, 1:1, 2:3, 3:2,
//     ...), `resolution` 1k|2k|4k (the ONLY price lever: $0.055 / $0.132 / $0.715), `output_format`
//     jpeg|png (default jpeg). No seed field.
//   blackforestlabs/flux-2/dev/edit — required `image_urls` (1-3; extras ignored) + `prompt`;
//     `image_size` presets, `seed`, `output_format` jpeg|png|webp.
// Result: `output.image` or `output.images[]` (URLs), fetched from /v1/requests/{id}/result.
//
// Reference images: the docs ask for publicly reachable HTTPS URLs and document no upload
// endpoint. A ref that IS a URL passes through untouched; a local file is sent as a
// `data:<mime>;base64,` URI (the schema's `image_uri` format). VERIFY LIVE: data-URI acceptance is
// not stated on the pages — if RunComfy rejects it, host the file and pass `--ref role:https://…`.

export const RUNCOMFY_EDIT_MODELS = {
  "blackforestlabs/flux-3/image-edit": { refField: "images", maxRefs: 10, shape: "flux-3" },
  "blackforestlabs/flux-2/dev/edit": { refField: "image_urls", maxRefs: 3, shape: "flux-2" },
};

// GPT-Image-2 through RunComfy, an opt-in (`--backend runcomfy --model gpt-image-2`). OpenAI's own route
// is retired; RunComfy has not said how long it keeps the model. Source: runcomfy.com model API page, checked 2026-12-22: `prompt`, `aspect_ratio`,
// `resolution` 1k|2k|4k, `quality` low|medium|high, `output_format`; no seed, no transparency. Its
// /edit sibling takes publicly reachable https images only and the harness holds local files, so
// references are refused here rather than dropped.
export const RUNCOMFY_GPT_IMAGE_2 = {
  id: "openai/gpt-image-2/text-to-image",
  qualities: ["low", "medium", "high"],
};
export const RUNCOMFY_GPT_REFS =
  "gpt-image-2 on RunComfy takes no reference images here (RunComfy wants public https links, not local files). Use an OpenAI model, such as gpt-image-2.5-flare, which takes them";

export const runcomfyGptBody = (req) => ({
  prompt: req.prompt,
  aspect_ratio: SIZE_TO_ASPECT[req.size] ?? "1:1",
  resolution: "1k",
  quality: req.quality ?? "high",
  output_format: "png",
});

const REF_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

const SIZE_TO_ASPECT = { "1024x1024": "1:1", "1024x1536": "2:3", "1536x1024": "3:2" };

export const isRunComfyEditModel = (model) =>
  Object.hasOwn(RUNCOMFY_EDIT_MODELS, String(model ?? ""));

export const isUrlRef = (r) => /^https?:\/\//i.test(String(r?.url ?? ""));

/** One ref → the string RunComfy reads: its URL, else a data URI of the bytes. */
export function refUri(r) {
  if (isUrlRef(r)) return r.url;
  return `data:${r.mimeType};base64,${r.base64}`;
}

/** Throws a clear error for a runcomfy request the API would refuse or silently mis-handle. */
export function assertRunComfyRefs(req) {
  const model = String(req.model ?? "");
  const spec = RUNCOMFY_EDIT_MODELS[model];
  const refs = req.refs ?? [];
  if (!spec) {
    if (refs.length && model === RUNCOMFY_GPT_IMAGE_2.id) throw new Error(RUNCOMFY_GPT_REFS);
    if (refs.length)
      throw new Error(
        `runcomfy model "${model}" takes no reference images — use an edit model (${Object.keys(RUNCOMFY_EDIT_MODELS).join(", ")}) or backend=openai|google`,
      );
    return;
  }
  if (!refs.length)
    throw new Error(
      `runcomfy edit model "${model}" requires at least one reference image (--ref role:<path|https-url>)`,
    );
  if (refs.length > spec.maxRefs)
    throw new Error(
      `runcomfy model "${model}" accepts at most ${spec.maxRefs} reference images (got ${refs.length})`,
    );
  for (const r of refs) {
    if (isUrlRef(r)) continue;
    if (!r?.base64) throw new Error("runcomfy reference image has neither a URL nor file content");
    if (!REF_MIMES.has(r.mimeType))
      throw new Error(
        `runcomfy reference image mimeType "${r.mimeType}" is not one of ${[...REF_MIMES].join(", ")}`,
      );
  }
}

/** The JSON body for an edit model. `imageSize` is the caller's SIZE_TO_RUNCOMFY preset. */
export function runcomfyEditBody(req, imageSize) {
  const spec = RUNCOMFY_EDIT_MODELS[req.model];
  const refs = (req.refs ?? []).map(refUri);
  if (spec.shape === "flux-3")
    return {
      prompt: req.prompt,
      images: refs,
      aspect_ratio: SIZE_TO_ASPECT[req.size] ?? "auto",
      resolution: "1k",
      output_format: "png",
    };
  const body = {
    prompt: req.prompt,
    image_urls: refs,
    image_size: imageSize,
    output_format: "png",
  };
  if (req.seed != null) body.seed = req.seed;
  return body;
}
