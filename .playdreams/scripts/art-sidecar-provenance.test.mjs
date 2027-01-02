// Sidecar provenance (plan 2026-11-20 §5, G6): a run.json or <stem>.json beside a clip, read for a
// fixed key whitelist, at most 64 KB, invalid JSON -> null, the service derived from a recorded
// provider or the host of a status/result URL, and only the sidecar's file name (never a path).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SIDECAR_KEYS, SIDECAR_MAX_BYTES, sidecarProvenance } from "./art-sidecar-provenance.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function clipDir(files = {}) {
  const dir = join(makeTempDir("g6-sidecar-"), "clips");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "fly.mp4"), Buffer.from("not really a video"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return { dir, clip: join(dir, "fly.mp4") };
}

const RUN = {
  at: "2026-10-17T20:30:53.628Z",
  jobId: "job-1",
  model: "wan-ai/wan-2-2/image-to-video",
  resolution: "480P",
  durationSec: 5,
  prompt: "a sparrow flying",
  negativePrompt: "camera movement",
  seed: 101,
  estCostUsd: 0.13,
  costUsd: 0.13,
  costBasis: "catalogue",
  elapsedSec: 73.7,
  apiKey: "sk-secret",
  statusBody: {
    request_id: "r-1",
    status_url: "https://model-api.runcomfy.net/v1/requests/r-1/status",
  },
  videoUrl: "https://storage.example.net/out.mp4",
};

test("the key whitelist: known keys kept, everything else dropped", () => {
  const { clip } = clipDir({ "run.json": JSON.stringify(RUN) });
  const out = sidecarProvenance(clip);
  assert.equal(out.from, "run.json");
  const f = out.fields;
  assert.equal(f.model, RUN.model);
  assert.equal(f.prompt, RUN.prompt);
  assert.equal(f.negativePrompt, RUN.negativePrompt);
  assert.equal(f.seed, 101);
  assert.equal(f.costUsd, 0.13);
  assert.equal(f.estCostUsd, 0.13);
  assert.equal(f.jobId, "job-1");
  assert.equal(f.at, RUN.at);
  assert.equal(f.resolution, "480P");
  assert.equal(f.durationSec, 5);
  for (const k of Object.keys(f)) assert.ok(SIDECAR_KEYS.includes(k), `unexpected key ${k}`);
  for (const k of ["apiKey", "costBasis", "elapsedSec", "statusBody", "videoUrl"])
    assert.equal(k in f, false, k);
});

test("service: a recorded provider wins, else the host of a status or result URL", () => {
  const a = clipDir({ "run.json": JSON.stringify(RUN) });
  assert.equal(sidecarProvenance(a.clip).fields.service, "model-api.runcomfy.net");
  const b = clipDir({ "run.json": JSON.stringify({ ...RUN, provider: "runcomfy" }) });
  assert.equal(sidecarProvenance(b.clip).fields.service, "runcomfy");
  assert.equal(sidecarProvenance(b.clip).fields.provider, "runcomfy");
  const c = clipDir({
    "run.json": JSON.stringify({ model: "m", resultUrl: "javascript:alert(1)" }),
  });
  assert.equal("service" in sidecarProvenance(c.clip).fields, false);
});

test("<stem>.json beside the clip is preferred over run.json", () => {
  const { clip } = clipDir({
    "run.json": JSON.stringify({ model: "from-run" }),
    "fly.json": JSON.stringify({ model: "from-stem" }),
  });
  const out = sidecarProvenance(clip);
  assert.equal(out.from, "fly.json");
  assert.equal(out.fields.model, "from-stem");
});

test("over 64 KB, invalid JSON, a non-object, or no known key -> null", () => {
  const big = JSON.stringify({ model: "m", pad: "x".repeat(SIDECAR_MAX_BYTES) });
  assert.equal(SIDECAR_MAX_BYTES, 64 * 1024);
  assert.equal(sidecarProvenance(clipDir({ "run.json": big }).clip), null);
  assert.equal(sidecarProvenance(clipDir({ "run.json": "{ not json" }).clip), null);
  assert.equal(sidecarProvenance(clipDir({ "run.json": "[1, 2]" }).clip), null);
  assert.equal(sidecarProvenance(clipDir({ "run.json": '"text"' }).clip), null);
  assert.equal(sidecarProvenance(clipDir({ "run.json": '{"other": 1}' }).clip), null);
  assert.equal(sidecarProvenance(clipDir().clip), null);
});

test("values: strings are capped, objects and arrays under known keys are dropped", () => {
  const long = "p".repeat(10000);
  const { clip } = clipDir({
    "run.json": JSON.stringify({ prompt: long, seed: { x: 1 }, model: ["a"], costUsd: 0.5 }),
  });
  const f = sidecarProvenance(clip).fields;
  assert.ok(f.prompt.length <= 4000);
  assert.equal("seed" in f, false);
  assert.equal("model" in f, false);
  assert.equal(f.costUsd, 0.5);
});
