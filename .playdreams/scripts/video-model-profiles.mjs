// Per-model knowledge for the Sprites video models — the video twin of image-model-profiles.mjs:
// which hosts serve a model, what each host takes and charges, how to prompt it and how its clips
// are keyed and sampled. Pure data. The adapters (video-providers/*) stay the transport and pricing
// authority; a test pins this module to them (model ids, prices, the magenta suffix, the matte
// defaults in sprite-studio-schema.mjs), so the knowledge cannot drift from the code.
//
// Wan 2.2 on RunComfy: the setup a field project (2026-10) verified with paid
// clips. Wan 2.2 on Alibaba Cloud: the official Model Studio docs, checked 2026-11-17. Gemini Omni 1.2
// Flash: Google's docs and one paid 3 s clip ($0.219555), both 2026-12-25.
import { GEMINI_API_BASE } from "./jen-config.mjs";
import { OMNI_MODEL_ID } from "./video-providers/omni-modes.mjs";
import { DASHSCOPE_API_BASE } from "./video-providers/wan-dashscope.mjs";
import { RUNCOMFY_API_BASE } from "./video-providers/wan-http.mjs";

// The hosts come from the adapters that own them, so no paid-host literal lives here.
const DASHSCOPE_API =
  "https://www.alibabacloud.com/help/en/model-studio/legacy-image-to-video-api-reference/";
const DASHSCOPE_PRICING = "https://www.alibabacloud.com/help/en/model-studio/model-pricing";

export const WAN_22 = {
  family: "wan-2.2",
  label: "Wan 2.2 image-to-video",
  defaultFor: "sprites",
  providers: {
    runcomfy: {
      modelId: "wan-ai/wan-2-2/image-to-video",
      api: "RunComfy hosted model API (not a ComfyUI workflow: no workflow file, no LoRA)",
      endpoint: RUNCOMFY_API_BASE,
      keyEnv: "RUNCOMFY_TOKEN",
      body: "prompt, img_url, resolution, duration 5, prompt_extend false, negative_prompt?, seed?",
      resolutions: { "480P": 0.026, "1080P": 0.09 }, // USD per second
      offered: "480P only (a 5 s clip is $0.13); 1080P ($0.45) needs a resolution control first",
      durationsSec: [5],
      output: "624x624 at 30 fps, 150 frames per 5 s clip (measured)",
      notExposed: ["steps", "sampler", "cfg"],
      billing: "a failed request is booked charged (RunComfy does not document failure billing)",
      sources: ["https://www.runcomfy.com/models/wan-ai/wan-2-2/api"],
    },
    dashscope: {
      modelId: "wan2.2-i2v-plus",
      api: "Alibaba Cloud Model Studio (DashScope) async task: POST video-synthesis, GET /api/v1/tasks/{id}",
      endpoint: `${DASHSCOPE_API_BASE} (or a workspace host in DASHSCOPE_API_BASE)`,
      keyEnv: "DASHSCOPE_API_KEY",
      body: "model, input {prompt, img_url, negative_prompt?}, parameters {resolution, duration 5, prompt_extend false, watermark false, seed?}",
      resolutions: { "480P": 0.02, "1080P": 0.1 }, // USD per second, Singapore
      offered: "480P only, reserved at $0.101 per 5 s clip (Beijing's $0.02007/s, rounded up)",
      durationsSec: [5],
      output: "MP4 H.264, 30 fps; the video URL expires after 24 h",
      startImage: "JPEG/PNG without alpha/BMP/WEBP, 240-8000 px a side, at most 10 MB",
      billing: "failed requests are not billed",
      sources: [DASHSCOPE_API, DASHSCOPE_PRICING],
    },
  },
  conditioning:
    "one start image only; no end frame, no aspect field (the clip follows the start image)",
  // The Sprites Generate modal greys its End slot for every model whose catalogue conditioning
  // lacks "start+end" (both Wan 2.2 hosts). Alibaba Cloud does ship a separate first-and-last-frame
  // Wan model; it is NOT wired (a new adapter model on the DashScope transport), recorded here so
  // the next step starts from the docs. Checked 2026-11-18.
  endFrame: {
    supported: false,
    alternative: {
      modelId: "wan2.2-kf2v-flash",
      host: "dashscope",
      body: "input { first_frame_url, last_frame_url, prompt }, parameters { resolution 480P|720P|1080P (default 720P), prompt_extend }; duration fixed at 5 s",
      endpoint: "POST /api/v1/services/aigc/image2video/video-synthesis (async)",
      price:
        "$0.015/s at 480P, $0.036/s at 720P, $0.07/s at 1080P (Singapore); failed tasks not billed",
      sources: [
        "https://www.alibabacloud.com/help/en/model-studio/legacy-image-to-video-by-first-and-last-frame-api-reference",
        "https://www.alibabacloud.com/help/en/model-studio/image-to-video-first-and-last-frames-guide",
        DASHSCOPE_PRICING,
      ],
    },
  },
  transparency: "none: every clip is generated on a flat key colour and keyed out afterwards",
  prompting: {
    // The exact suffix lives in video-providers/prompt-suffix.mjs; the adapters refuse a prompt without it.
    suffix: "every prompt ends asking for a solid flat key-colour background and a locked camera",
    startImage:
      "put the start image on a flat key colour that contrasts with the subject (#FF00FF by default; #0000FF for a magenta or pink subject)",
    dos: [
      "Describe one motion of one subject; keep the subject fully in frame.",
      "Keep prompt_extend off so the host does not rewrite the background instruction.",
      "Keep the prompt under 800 characters, the suffix included.",
    ],
    donts: [
      "Do not describe scenery, camera moves or cast shadows: the ground must stay one flat colour.",
      "Do not ask for an end frame or a loop: Wan 2.2 takes a start frame only.",
    ],
  },
  keying: { mode: "soft", distanceInner: 0.1, distanceOuter: 0.26, despill: true },
  frames: {
    sampleFps: 12,
    maxSide: 260,
    configurable:
      "jen-video-to-frames --fps / --maxdim; the studio's render.maxDim and render.matte",
  },
  spend: "pre-submit budget check; a failed submit is never retried (every retry is money)",
};

export const OMNI_12 = {
  family: "gemini-omni-1.2",
  label: "Gemini Omni 1.2 Flash",
  defaultFor: null,
  providers: {
    google: {
      modelId: OMNI_MODEL_ID,
      api: "Gemini Interactions API, as a background job: POST /interactions, GET /interactions/{id}",
      endpoint: GEMINI_API_BASE,
      keyEnv: "GEMINI_API_KEY",
      resolutions: { "720p": 0.0695 }, // USD per second of video, without input and thinking
      offered: "720p only; a clip reserves its video price plus $0.05 for input and thinking",
      durationsSec: [3, 4, 5, 6, 8, 10],
      output: "MP4 at 24 fps, 16:9 or 9:16, always with a sound track (dropped by the extraction)",
      startImage: "PNG, JPEG or WebP; a cutout is laid on magenta and widened to the clip's shape",
      billing:
        "a 4xx refusal is not billed; a job accepted and then failed is booked charged (not documented)",
      retention: "Google keeps the frames, prompt and clip 55 days by default, then deletes them",
      sources: [
        "https://aistudio.google.com/docs/omni",
        "https://aistudio.google.com/docs/pricing",
        "https://aistudio.google.com/docs/billing",
      ],
    },
  },
  conditioning: "a start image, and optionally an end image; the same image twice asks for a loop",
  transparency: "none: every clip is generated on a flat key colour and keyed out afterwards",
};

export const VIDEO_MODEL_PROFILES = { [WAN_22.family]: WAN_22, [OMNI_12.family]: OMNI_12 };
