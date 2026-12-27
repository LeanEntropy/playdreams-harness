// Which backend and model an image request runs on when it does not say, for art-gen and the studio's
// quote and generate actions. In order: the --backend given; the one its --model belongs to; the
// project's JEN_DEFAULT_ART_TOOL; else openai. The answer is written into the request, so the quote,
// the approval and the run all name the same backend and model.
import { canonicalModelId } from "./image-model-profiles.mjs";
import { RUNCOMFY_GPT_IMAGE_2 } from "./runcomfy-models.mjs";
import { DEFAULT_BACKEND, IMAGE_MODELS } from "./sprite-studio-backends.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

const LOCAL = "comfyui-local";
const CLOUD = [...new Set(IMAGE_MODELS.map((m) => m.backend))].filter((b) => b !== LOCAL);

/** Local ComfyUI needs a prebuilt workflow that art-gen cannot supply, so say so before a quote. */
export function refuseLocal({ backend, model } = {}) {
  if (backend !== LOCAL && model !== "local") return;
  throw new StoreError(
    "NO_BACKEND",
    `local ComfyUI cannot generate here yet: it needs a prebuilt ComfyUI workflow, which art-gen does not build. Use --backend ${CLOUD.join(" | ")}, and set JEN_DEFAULT_ART_TOOL in .env to one of those if it says ${LOCAL}.`,
  );
}

function configured(cfg) {
  const b = cfg?.generation?.backend ?? DEFAULT_BACKEND;
  if (b === LOCAL || CLOUD.includes(b)) return b;
  throw new StoreError(
    "BAD_FIELD",
    `JEN_DEFAULT_ART_TOOL is "${b}" in .env; use one of ${CLOUD.join(" | ")}`,
  );
}

/** `req` with its backend settled, and gpt-image-2 on RunComfy given RunComfy's own model id. */
export function withBackend(req, cfg) {
  const { model } = req;
  const backend =
    req.backend ??
    (model === undefined
      ? configured(cfg)
      : IMAGE_MODELS.find((m) => m.id === canonicalModelId(model))?.backend);
  refuseLocal({ backend, model });
  const onRunComfy = backend === "runcomfy" && model === "gpt-image-2";
  return {
    ...req,
    ...(backend === undefined ? {} : { backend }),
    ...(onRunComfy ? { model: RUNCOMFY_GPT_IMAGE_2.id } : {}),
  };
}
