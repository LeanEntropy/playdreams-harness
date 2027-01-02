// The Wan 2.2 knowledge entry is pinned to the code it describes: the RunComfy adapter's model id,
// body and price, the magenta suffix the adapters enforce, and the studio's matte defaults.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { newSpriteSet } from "./sprite-studio-schema.mjs";
import { OMNI_12, VIDEO_MODEL_PROFILES, WAN_22 } from "./video-model-profiles.mjs";
import { info as omni } from "./video-providers/omni.mjs";
import { MAGENTA_PROMPT_SUFFIX } from "./video-providers/prompt-suffix.mjs";
import { buildSubmitBody } from "./video-providers/wan.mjs";
import { estimateCost, info, WAN_MODEL_ID } from "./video-providers/wan-modes.mjs";

test("the RunComfy Wan 2.2 entry matches the adapter: id, 5 s only, 480P at $0.026/s", () => {
  const rc = WAN_22.providers.runcomfy;
  assert.equal(rc.modelId, WAN_MODEL_ID);
  assert.equal(rc.keyEnv, info.credentials[0].env);
  assert.deepEqual(rc.durationsSec, [5]);
  const est = estimateCost({
    modelId: WAN_MODEL_ID,
    durationSec: 5,
    resolution: "480p",
    aspectRatio: "source",
  });
  assert.equal(est.upperBoundUsd, Math.round(rc.resolutions["480P"] * 5 * 100) / 100);
  assert.deepEqual(
    info.models[0].modes.map((m) => [m.durationSec, m.resolution]),
    [[5, "480p"]],
  );
});

test("the RunComfy body is the verified one: 480P, duration 5, prompt_extend false", () => {
  const body = buildSubmitBody({
    prompt: `walks, ${MAGENTA_PROMPT_SUFFIX}`,
    conditioningImages: { start: fileURLToPath(import.meta.url) },
    resolution: "480p",
    durationSec: 5,
    seed: 7,
  });
  assert.equal(body.resolution, "480P");
  assert.equal(body.duration, 5);
  assert.equal(body.prompt_extend, false);
  assert.equal(body.seed, 7);
  for (const k of ["steps", "sampler", "cfg"]) assert.equal(body[k], undefined);
});

test("prompting and keying are the code's own: suffix asks for a flat ground and a locked camera", () => {
  assert.match(MAGENTA_PROMPT_SUFFIX, /solid flat #FF00FF/);
  assert.match(MAGENTA_PROMPT_SUFFIX, /locked camera/);
  const matte = newSpriteSet({ id: "s", displayName: "s", kind: "character", now: "t" }).render
    .matte;
  for (const k of ["mode", "distanceInner", "distanceOuter", "despill"])
    assert.equal(WAN_22.keying[k], matte[k], k);
  assert.equal(WAN_22.frames.maxSide, 260);
  assert.equal(WAN_22.frames.sampleFps, 12);
  assert.ok(WAN_22.prompting.dos.length && WAN_22.prompting.donts.length);
  assert.equal(VIDEO_MODEL_PROFILES["wan-2.2"], WAN_22);
});

test("the Omni profile matches the adapter's model, durations and per-second price", () => {
  const { providers, family } = OMNI_12;
  const model = omni.models[0];
  assert.equal(VIDEO_MODEL_PROFILES[family], OMNI_12);
  assert.equal(providers.google.modelId, model.id);
  const sizes = [...new Set(model.modes.map((m) => m.resolution))];
  assert.deepEqual(Object.keys(providers.google.resolutions), sizes);
  assert.deepEqual(providers.google.durationsSec, [
    ...new Set(model.modes.map((m) => m.durationSec)),
  ]);
  for (const m of model.modes) {
    const extras = m.usd - m.durationSec * providers.google.resolutions[m.resolution];
    assert.ok(extras >= 0.05 && extras < 0.061, `${m.durationSec} s: ${extras}`);
  }
});
