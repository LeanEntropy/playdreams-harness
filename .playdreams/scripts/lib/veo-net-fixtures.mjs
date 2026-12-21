// Shared fixtures for the Veo networked tests — the contract-shape cases
// (video-providers-veo-net.test.mjs) and the spend-safety cases
// (video-providers-veo-net-spend.test.mjs), split across two files to keep each under the line cap.
// No live call is ever made: every ctx carries an INJECTED fetch, and the conditioning images are
// real files in a temp dir so the adapter's multipart attach has bytes to read.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendMagentaSuffix } from "../video-providers/prompt-suffix.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const API_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
export const SUFFIXED = appendMagentaSuffix("a knight walking in place");

const IMG_DIR = makeTempDir("veo-cond-");
export const START_IMG = join(IMG_DIR, "start.png");
export const END_IMG = join(IMG_DIR, "end.png");
writeFileSync(START_IMG, Buffer.from("START-FRAME-PNG-BYTES"));
writeFileSync(END_IMG, Buffer.from("END-FRAME-PNG-BYTES-longer"));

export const baseCtx = () => ({
  apiKey: "test-key",
  apiBase: API_BASE,
  clock: () => 1_700_000_000_000,
});

export function validReq(overrides = {}) {
  return {
    providerId: "google",
    modelId: "veo-3.1-fast-generate-preview",
    prompt: SUFFIXED,
    durationSec: 4,
    resolution: "720p",
    aspectRatio: "16:9",
    conditioning: "start",
    conditioningImages: { start: START_IMG },
    clientRequestId: "sk_test_0007",
    ...overrides,
  };
}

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
