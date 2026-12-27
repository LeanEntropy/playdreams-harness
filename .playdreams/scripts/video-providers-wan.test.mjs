// The Wan 2.2 (RunComfy) adapter, driven entirely by an injected, recorded HTTP transport — no live
// call is ever made, $0. Covers the mode table and pricing, the exact submit request, every refusal
// that must happen before the network, polling (including RunComfy's lagging-result quirk), the
// download that must never carry the token to the storage host, cancel, and secret scrubbing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  fakeFetch,
  jsonResponse,
  SECRET,
  START_BYTES,
  videoResponse,
  WAN_BASE,
  wanCtx,
  wanReq,
} from "./lib/wan-net-fixtures.mjs";
import { getProvider, listProviders, providerForModel } from "./video-providers/index.mjs";
import * as wan from "./video-providers/wan.mjs";
import { WAN_MODEL_ID } from "./video-providers/wan-modes.mjs";

const SUBMIT_URL = `${WAN_BASE}/models/${WAN_MODEL_ID}`;
const statusUrl = (id) => `${WAN_BASE}/requests/${id}/status`;

test("registered beside Omni, found by model id, priced at $0.13 for 5 s / 480p", () => {
  assert.equal(getProvider("runcomfy"), wan);
  assert.equal(providerForModel(WAN_MODEL_ID), wan);
  assert.ok(providerForModel("gemini-omni-1.2-flash"));
  assert.deepEqual(
    listProviders().map((i) => i.providerId),
    ["runcomfy", "dashscope", "google"],
  );
  assert.deepEqual(wan.estimateCost(wanReq()), {
    currency: "USD",
    upperBoundUsd: 0.13,
    basis: "mode table",
  });
  assert.throws(() => wan.estimateCost(wanReq({ durationSec: 8 })), /OFF_TABLE|no price/);
});

test("validateRequest refuses what Wan cannot do", () => {
  const code = (o) => wan.validateRequest(wanReq(o)).code;
  assert.equal(wan.validateRequest(wanReq()).ok, true);
  assert.equal(code({ conditioning: "start+end" }), "UNSUPPORTED_CONDITIONING");
  assert.equal(
    code({ conditioningImages: { start: "a.png", end: "b.png" } }),
    "UNSUPPORTED_CONDITIONING",
  );
  assert.equal(code({ conditioningImages: {} }), "MISSING_CONDITIONING_IMAGE");
  assert.equal(code({ aspectRatio: "16:9" }), "OFF_TABLE_MODE");
  assert.equal(code({ resolution: "720p" }), "OFF_TABLE_MODE");
  assert.equal(code({ prompt: "x".repeat(800) }), "PROMPT_TOO_LONG");
  assert.equal(code({ nativeLoop: true }), "UNSUPPORTED_FIELD");
});

test("submit sends the documented JSON body with the start frame as a data URI", async () => {
  const fetch = fakeFetch([
    {
      expect: ({ url, init }) => {
        assert.equal(url, SUBMIT_URL);
        assert.equal(init.method, "POST");
        assert.equal(init.headers.Authorization, `Bearer ${SECRET}`);
        assert.equal(init.headers["Content-Type"], "application/json");
        assert.equal(init.headers["Idempotency-Key"], undefined, "RunComfy documents none");
        const b = JSON.parse(init.body);
        assert.equal(b.prompt, wanReq().prompt);
        assert.equal(b.img_url, `data:image/png;base64,${START_BYTES.toString("base64")}`);
        assert.equal(b.resolution, "480P");
        assert.equal(b.duration, 5);
        assert.equal(b.prompt_extend, false);
        assert.equal(b.negative_prompt, "camera movement");
        assert.equal(b.seed, 7);
      },
      response: () => jsonResponse(200, { request_id: "req-1", status: "in_queue" }),
    },
  ]);
  const out = await wan.submit(
    wanReq({ negativePrompt: "camera movement", seed: 7 }),
    wanCtx(fetch),
  );
  assert.deepEqual(out, {
    providerJobId: "req-1",
    submittedAt: new Date(1_700_000_000_000).toISOString(),
    providerState: "in_queue",
    tokenSlot: "primary", // the slot NAME that submitted, for the job record; never the value
  });
});

test("ext.runcomfy cannot re-prompt, re-condition or switch on prompt rewriting", () => {
  const b = wan.buildSubmitBody(
    wanReq({
      ext: { runcomfy: { prompt: "evil", img_url: "https://x", prompt_extend: true, foo: "bar" } },
    }),
  );
  assert.equal(b.prompt, wanReq().prompt);
  assert.match(b.img_url, /^data:image\/png;base64,/);
  assert.equal(b.prompt_extend, false);
  assert.equal(b.foo, "bar");
});

test("pre-network refusals never touch the transport and are marked releasable", async () => {
  const cases = [
    [wanReq(), { apiKey: "" }, "MISSING_CREDENTIAL"],
    [wanReq(), { fetch: undefined }, "NO_TRANSPORT"],
    [wanReq({ prompt: "no suffix here" }), {}, "MISSING_MAGENTA_SUFFIX"],
    [wanReq({ clientRequestId: "" }), {}, "MISSING_CLIENT_REQUEST_ID"],
    [wanReq({ conditioning: "start+end" }), {}, "UNSUPPORTED_CONDITIONING"],
    [
      wanReq({ conditioningImages: { start: "C:/nope/missing.png" } }),
      {},
      "CONDITIONING_UNREADABLE",
    ],
  ];
  for (const [req, over, want] of cases) {
    const fetch = fakeFetch([]);
    const e = await wan.submit(req, wanCtx(fetch, over)).catch((x) => x);
    assert.equal(e.code, want);
    assert.equal(e.preNetwork, true, want);
    assert.equal(fetch.calls.length, 0, want);
    if (want === "MISSING_CREDENTIAL") assert.match(e.message, /RUNCOMFY_TOKEN/);
  }
});

test("a 2xx with no request_id is UNKNOWN_BILLING, never a clean job", async () => {
  const fetch = fakeFetch([{ response: () => jsonResponse(200, { status: "in_queue" }) }]);
  const e = await wan.submit(wanReq(), wanCtx(fetch)).catch((x) => x);
  assert.equal(e.code, "UNKNOWN_BILLING");
  assert.notEqual(e.preNetwork, true);
});

test("an auth failure names the env var and never echoes the token", async () => {
  const fetch = fakeFetch([
    { response: () => jsonResponse(401, { detail: `invalid token ${SECRET}` }) },
  ]);
  const e = await wan.submit(wanReq(), wanCtx(fetch)).catch((x) => x);
  assert.equal(e.code, "AUTH");
  assert.equal(e.httpStatus, 401);
  assert.match(e.message, /RUNCOMFY_TOKEN/);
  assert.ok(!e.message.includes(SECRET), e.message);
  assert.ok(!JSON.stringify(e).includes(SECRET));
});

test("poll maps RunComfy states and waits for the result to carry a video", async () => {
  const steps = [
    [{ status: "in_queue" }, null, "pending", "unknown"],
    [{ status: "in_progress" }, null, "running", "unknown"],
    [{ status: "completed" }, { status: "completed", output: {} }, "running", "unknown"],
    [
      { status: "completed" },
      { output: { video: "https://cdn.example/v.mp4" } },
      "succeeded",
      "charged",
    ],
    [
      { status: "completed" },
      { status: "failed", error: { code: 3043, message: "oom" } },
      "failed",
      "charged",
    ],
    [{ status: "failed", error: "boom" }, null, "failed", "charged"],
    [{ status: "cancelled" }, null, "cancelled", "not-charged"],
    [{ status: "mystery" }, null, "unknown", "unknown"],
  ];
  for (const [status, result, state, billing] of steps) {
    const script = [{ response: () => jsonResponse(200, status) }];
    if (result) script.push({ response: () => jsonResponse(200, result) });
    const out = await wan.poll("req-1", wanCtx(fakeFetch(script)));
    assert.equal(out.state, state, JSON.stringify(status));
    assert.equal(out.billing.status, billing, JSON.stringify(status));
    assert.equal(out.progress, null);
  }
});

test("fetchResult streams the clip to disk and never sends the token to the storage host", async () => {
  const dest = join(makeTempDir("wan-dl-"), "clip.mp4");
  const fetch = fakeFetch([
    { response: () => jsonResponse(200, { status: "completed" }) },
    { response: () => jsonResponse(200, { output: { video: "https://storage.example/o/v.mp4" } }) },
    {
      expect: ({ url, init }) => {
        assert.equal(url, "https://storage.example/o/v.mp4");
        assert.equal(init.headers.Authorization, undefined);
      },
      response: () => videoResponse(),
    },
  ]);
  const out = await wan.fetchResult("req-1", dest, wanCtx(fetch));
  assert.equal(readFileSync(dest, "utf8"), "FAKE-MP4-BYTES");
  assert.equal(out.bytes, 14);
  assert.equal(out.mimeType, "video/mp4");
  assert.deepEqual([out.durationSec, out.width, out.height], [5, 832, 480]);
  assert.match(out.sha256, /^[0-9a-f]{64}$/);
});

test("fetchResult refuses a job that has not finished or failed", async () => {
  const running = fakeFetch([{ response: () => jsonResponse(200, { status: "in_progress" }) }]);
  assert.equal(
    (await wan.fetchResult("r", "x", wanCtx(running)).catch((e) => e)).code,
    "NOT_READY",
  );
  const failed = fakeFetch([{ response: () => jsonResponse(200, { status: "failed" }) }]);
  assert.equal(
    (await wan.fetchResult("r", "x", wanCtx(failed)).catch((e) => e)).code,
    "JOB_FAILED",
  );
});

test("cancel is confirmed only when RunComfy then reports the request cancelled", async () => {
  const ok = fakeFetch([
    { response: () => jsonResponse(200, {}) },
    {
      expect: ({ url }) => assert.equal(url, statusUrl("req-1")),
      response: () => jsonResponse(200, { status: "cancelled" }),
    },
  ]);
  assert.deepEqual(await wan.cancel("req-1", wanCtx(ok)), { ok: true });
  const late = fakeFetch([
    { response: () => jsonResponse(200, {}) },
    { response: () => jsonResponse(200, { status: "in_progress" }) },
  ]);
  assert.equal((await wan.cancel("req-1", wanCtx(late))).ok, false);
  const refused = fakeFetch([{ response: () => jsonResponse(400, { detail: "running" }) }]);
  const r = await wan.cancel("req-1", wanCtx(refused));
  assert.equal(r.ok, false);
  assert.match(r.reason, /refused the cancel \(HTTP 400\)/, "an HTTP error keeps its own reason");
  const running = fakeFetch([
    { response: () => jsonResponse(202, { outcome: "not_cancellable" }) },
    { response: () => jsonResponse(200, { status: "in_progress" }) },
  ]);
  assert.deepEqual(await wan.cancel("req-1", wanCtx(running)), {
    ok: false,
    reason: "RunComfy can only cancel a video that is still waiting in its queue.",
  });
});
