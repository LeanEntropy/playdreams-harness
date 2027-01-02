// Shared fixtures for the Gemini Omni adapter tests. No live call is ever made: every ctx carries an
// INJECTED fetch, and the conditioning images are real files in a temp dir so the adapter has a
// picture to read.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodePng } from "../png-codec.mjs";
import { OMNI_MODEL_ID } from "../video-providers/omni-modes.mjs";
import { appendMagentaSuffix } from "../video-providers/prompt-suffix.mjs";
import { enterBudgetProject } from "./generator-spend-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

// A submit pays from the budget of the project it runs in, so the tests run in one that has a budget.
enterBudgetProject();

export const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const SUFFIXED = appendMagentaSuffix("a knight walking in place");
// A distinctive key: every leak assertion searches for it verbatim.
export const SECRET = "google-SECRET-key-4417";

const IMG_DIR = makeTempDir("omni-cond-");
const picture = (name, width, height, rgba) => {
  const path = join(IMG_DIR, name);
  const data = Buffer.alloc(width * height * 4, Buffer.from(rgba));
  writeFileSync(path, encodePng({ width, height, data }));
  return path;
};
export const START_IMG = picture("start.png", 2, 4, [10, 20, 30, 0]); // a cutout: all see-through
export const END_IMG = picture("end.png", 3, 2, [10, 20, 30, 255]);

/** The first bytes of an MP4, and something after them. */
export const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom-FAKE-CLIP")]);

export const baseCtx = (over = {}) => ({
  apiKey: SECRET,
  apiBase: API_BASE,
  clock: () => 1_700_000_000_000,
  ...over,
});

export function validReq(overrides = {}) {
  return {
    providerId: "google",
    modelId: OMNI_MODEL_ID,
    prompt: SUFFIXED,
    durationSec: 4,
    resolution: "720p",
    aspectRatio: "16:9",
    conditioning: "start",
    conditioningImages: { start: START_IMG },
    clientRequestId: "op_AB12:t-001",
    ...overrides,
  };
}

/** What Google reports for a 4 s clip: $0.0015 in, $0.278016 video, $0.0009 text, $0.0018 thinking. */
export const USAGE = {
  total_input_tokens: 1000,
  total_output_tokens: 23268,
  output_tokens_by_modality: [
    { modality: "video", tokens: 23168 },
    { modality: "text", tokens: 100 },
  ],
  total_thought_tokens: 200,
  total_tokens: 24468,
};
export const USAGE_USD = 0.282216;

/** A finished job as Google answers it, with `video` in place of the inline clip. */
export const finished = (video = { data: MP4.toString("base64") }, over = {}) => ({
  id: "v1_job",
  object: "interaction",
  status: "completed",
  usage: USAGE,
  steps: [
    { type: "thought", content: [{ type: "text", text: "thinking" }] },
    { type: "model_output", content: [{ type: "video", mime_type: "video/mp4", ...video }] },
  ],
  ...over,
});

// A recorded-fixture transport: a queue of scripted responses, each optionally asserting the
// request it was handed. Records every call so a test can prove what was (or was not) sent.
export function fakeFetch(script) {
  const calls = [];
  const queue = [...script];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected fetch to ${url}`);
    if (next.expect) next.expect({ url: String(url), init });
    return next.response();
  };
  fn.calls = calls;
  return fn;
}

export function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
