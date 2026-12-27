// Shared fixtures for the Wan 2.2 (RunComfy) adapter tests. No live call is ever made: every ctx
// carries an INJECTED fetch (omni-net-fixtures' recorded-script transport), and the start frame is a
// real file in a temp dir so the adapter has bytes to encode.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendMagentaSuffix } from "../video-providers/prompt-suffix.mjs";
import { WAN_MODEL_ID } from "../video-providers/wan-modes.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export { fakeFetch, jsonResponse } from "./omni-net-fixtures.mjs";

export const WAN_BASE = "https://model-api.runcomfy.net/v1";
// A distinctive token: every leak assertion searches for it verbatim.
export const SECRET = "rc-SECRET-token-7731";
export const START_BYTES = Buffer.from("WAN-START-FRAME-PNG");

const DIR = makeTempDir("wan-cond-");
export const WAN_START = join(DIR, "start.png");
writeFileSync(WAN_START, START_BYTES);

export const wanCtx = (fetch, over = {}) => ({
  fetch,
  apiKey: SECRET,
  apiBase: WAN_BASE,
  clock: () => 1_700_000_000_000,
  probe: () => ({ durationSec: 5, width: 832, height: 480 }),
  ...over,
});

export function wanReq(overrides = {}) {
  return {
    modelId: WAN_MODEL_ID,
    prompt: appendMagentaSuffix("a sparrow flapping its wings in place"),
    durationSec: 5,
    resolution: "480p",
    aspectRatio: "source",
    conditioning: "start",
    conditioningImages: { start: WAN_START },
    clientRequestId: "op_1:t-001",
    ...overrides,
  };
}

/** A Response with a streaming body, as the storage host returns the clip. */
export function videoResponse(bytes = Buffer.from("FAKE-MP4-BYTES")) {
  return new Response(bytes, { status: 200, headers: { "content-type": "video/mp4" } });
}
