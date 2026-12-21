// Wan 2.2 on Alibaba Cloud Model Studio, driven by an injected recorded transport — no live call,
// $0. Covers the registry, the price, the exact async submit, the alpha flattening the API needs,
// polling and billing, the key never leaving for the storage host, cancel, and provider selection.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { fakeFetch, jsonResponse, videoResponse } from "./lib/wan-net-fixtures.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { providerForModel, videoModelTable } from "./video-providers/index.mjs";
import { appendMagentaSuffix } from "./video-providers/prompt-suffix.mjs";
import * as ds from "./video-providers/wan-dashscope.mjs";
import { WAN_MODEL_ID } from "./video-providers/wan-modes.mjs";
import { resolveWanProvider, wanModelForProvider } from "./video-providers/wan-select.mjs";

const BASE = "https://dashscope-intl.aliyuncs.com";
const STUB = "ds-STUB-4412";
const dir = makeTempDir("wan-ds-");
const START = join(dir, "start.png");
// A 2x1 PNG: one opaque red pixel, one fully transparent pixel.
writeFileSync(
  START,
  encodePng({ width: 2, height: 1, data: Buffer.from([255, 0, 0, 255, 0, 0, 0, 0]) }),
);
const ctx = (fetch) => ({ fetch, apiKey: STUB, apiBase: BASE, clock: () => 0, probe: () => ({}) });
const req = (o = {}) => ({
  modelId: ds.DASHSCOPE_WAN_MODEL_ID,
  prompt: appendMagentaSuffix("a sparrow flapping in place"),
  durationSec: 5,
  resolution: "480p",
  aspectRatio: "source",
  conditioning: "start",
  conditioningImages: { start: START },
  clientRequestId: "op_1:t-001",
  ...o,
});

test("registered for wan2.2-i2v-plus, priced at the documented 480P rate", () => {
  assert.equal(providerForModel("wan2.2-i2v-plus"), ds);
  assert.equal(ds.estimateCost(req()).upperBoundUsd, 0.101);
  assert.equal(ds.info.credentials[0].env, "DASHSCOPE_API_KEY");
  assert.equal(ds.info.models[0].billedOn, "success");
  assert.equal(ds.validateRequest(req({ durationSec: 10 })).code, "OFF_TABLE_MODE");
  assert.equal(
    ds.validateRequest(req({ conditioningImages: {} })).code,
    "MISSING_CONDITIONING_IMAGE",
  );
});

test("submit: the async header, the documented body and an alpha-free start frame", async () => {
  const fetch = fakeFetch([
    { response: () => jsonResponse(200, { output: { task_id: "tk-1", task_status: "PENDING" } }) },
  ]);
  const out = await ds.submit(req({ seed: 3 }), ctx(fetch));
  assert.equal(out.providerJobId, "tk-1");
  const { url, init } = fetch.calls[0];
  assert.equal(url, `${BASE}/api/v1/services/aigc/video-generation/video-synthesis`);
  assert.equal(init.headers["X-DashScope-Async"], "enable");
  assert.equal(init.headers.Authorization, `Bearer ${STUB}`);
  const body = JSON.parse(init.body);
  assert.equal(body.model, "wan2.2-i2v-plus");
  assert.deepEqual(body.parameters, {
    resolution: "480P",
    duration: 5,
    prompt_extend: false,
    watermark: false,
    seed: 3,
  });
  const png = decodePng(Buffer.from(body.input.img_url.split(",")[1], "base64"));
  assert.deepEqual(
    [...png.data],
    [255, 0, 0, 255, 255, 0, 255, 255],
    "transparency flattened onto magenta",
  );
});

test("refusals before the network: no key, no magenta suffix", async () => {
  const fetch = fakeFetch([]);
  await assert.rejects(
    ds.submit(req(), { ...ctx(fetch), apiKey: "" }),
    /DASHSCOPE_API_KEY is not set/,
  );
  await assert.rejects(ds.submit(req({ prompt: "a sparrow" }), ctx(fetch)), /magenta/);
  assert.equal(fetch.calls.length, 0);
});

test("poll maps task states; a failure is not charged; the download carries no key", async () => {
  const fetch = fakeFetch([
    { response: () => jsonResponse(200, { output: { task_status: "RUNNING" } }) },
    {
      response: () =>
        jsonResponse(200, { output: { task_status: "FAILED", code: "X", message: `bad ${STUB}` } }),
    },
    {
      response: () =>
        jsonResponse(200, {
          output: { task_status: "SUCCEEDED", video_url: "https://oss.example/v.mp4" },
        }),
    },
    { response: () => videoResponse() },
  ]);
  const c = ctx(fetch);
  assert.equal((await ds.poll("tk-1", c)).state, "running");
  const failed = await ds.poll("tk-1", c);
  assert.equal(failed.state, "failed");
  assert.equal(failed.billing.status, "not-charged");
  assert.doesNotMatch(failed.error.message, new RegExp(STUB));
  await ds.fetchResult("tk-1", join(dir, "out.mp4"), c);
  assert.equal(fetch.calls[3].url, "https://oss.example/v.mp4");
  assert.equal(fetch.calls[3].init.headers.Authorization, undefined);
  assert.equal((await ds.cancel("tk-1", c)).ok, false);
});

test("provider selection: one key wins, both keys follow the setting, an override is checked", () => {
  const pick = (sp, setting) => resolveWanProvider({ secretsPresent: sp, setting });
  assert.equal(pick({ dashscope: true }, "runcomfy").providerId, "dashscope");
  assert.equal(pick({ runcomfy: true }).modelId, WAN_MODEL_ID);
  assert.equal(pick({ runcomfy: true, dashscope: true }, "dashscope").source, "config");
  assert.equal(pick({ runcomfy: true, dashscope: true }).providerId, "runcomfy");
  assert.equal(pick({}, null).source, "no-key");
  assert.equal(wanModelForProvider("dashscope"), "wan2.2-i2v-plus");
  assert.throws(() => wanModelForProvider("dashscope", WAN_MODEL_ID), /not served/);
  assert.throws(() => wanModelForProvider("fal"), /provider must be one of/);
});

test("the Generate modal's table marks keyless providers and flags Wan 2.2 as the default", () => {
  const rows = videoModelTable({ secretsPresent: { dashscope: true }, setting: null });
  const by = (id) => rows.find((r) => r.model.id === id);
  assert.equal(by("wan2.2-i2v-plus").isDefault, true);
  assert.equal(by("wan2.2-i2v-plus").keyPresent, true);
  assert.equal(by(WAN_MODEL_ID).keyPresent, false);
  assert.equal(by(WAN_MODEL_ID).keyEnv, "RUNCOMFY_TOKEN");
  assert.equal(rows.filter((r) => r.isDefault).length, 1);
});
