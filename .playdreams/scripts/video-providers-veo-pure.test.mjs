// The pure surface of the Veo adapter: the fixed magenta suffix, request validation (every
// off-table combination and unsupported field rejected, never ignored), the cost upper bound,
// and the registry shape the UI reads. No network, no fixtures — these functions never touch it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getProvider, listProviders, PROVIDERS } from "./video-providers/index.mjs";
import {
  appendMagentaSuffix,
  hasMagentaSuffix,
  MAGENTA_PROMPT_SUFFIX,
} from "./video-providers/prompt-suffix.mjs";
import * as veo from "./video-providers/veo.mjs";

// A request that passes validation, cloned-and-overridden per case.
function validReq(overrides = {}) {
  return {
    providerId: "google",
    modelId: "veo-3.1-fast-generate-preview",
    prompt: appendMagentaSuffix("a knight walking in place"),
    durationSec: 4,
    resolution: "720p",
    aspectRatio: "16:9",
    conditioning: "start",
    conditioningImages: { start: "C:\\store\\c\\a\\t\\raw\\start.png" },
    clientRequestId: "sk_test_0001",
    ...overrides,
  };
}

// ── the magenta suffix ───────────────────────────────────────────────────────

test("the magenta suffix is the exact spec text and is appended to a base prompt", () => {
  assert.equal(
    MAGENTA_PROMPT_SUFFIX,
    "on a solid flat #FF00FF magenta background, static locked camera, subject fully in frame, no shadow cast on the background, no background detail",
  );
  const out = appendMagentaSuffix("a red dragon breathing fire");
  assert.ok(out.startsWith("a red dragon breathing fire"));
  assert.ok(out.endsWith(MAGENTA_PROMPT_SUFFIX));
  assert.ok(hasMagentaSuffix(out));
});

test("hasMagentaSuffix tolerates trailing whitespace but not a reworded suffix", () => {
  const good = appendMagentaSuffix("a knight walking");
  // A stray trailing newline/space (e.g. from a textarea) must NOT falsely block a valid prompt.
  assert.ok(hasMagentaSuffix(`${good}\n`));
  assert.ok(hasMagentaSuffix(`${good}   \n\t`));
  // The exact-suffix discipline still holds: a truncated/reworded suffix is rejected.
  assert.equal(hasMagentaSuffix("a knight on a magenta background"), false);
  assert.equal(hasMagentaSuffix(`${good} and extra trailing words`), false);
});

test("the suffix is not overridable and appending is idempotent", () => {
  // The signature takes only the base prompt — there is no field through which a caller could
  // substitute a different suffix. A second call cannot duplicate the instruction.
  const once = appendMagentaSuffix("walk cycle");
  const twice = appendMagentaSuffix(once);
  assert.equal(once, twice);
  assert.equal((twice.match(/#FF00FF magenta background/g) || []).length, 1);
});

// ── validateRequest: rejects, never ignores ──────────────────────────────────

test("validateRequest accepts every offerable mode tuple", () => {
  const model = veo.info.models[0];
  for (const m of model.modes) {
    const r = veo.validateRequest(
      validReq({
        durationSec: m.durationSec,
        resolution: m.resolution,
        aspectRatio: m.aspectRatio,
      }),
    );
    assert.equal(r.ok, true, `${m.durationSec}s ${m.resolution} ${m.aspectRatio} should validate`);
  }
});

test("validateRequest rejects an off-table duration/resolution/aspect combination", () => {
  const badDuration = veo.validateRequest(validReq({ durationSec: 7 }));
  assert.equal(badDuration.ok, false);
  assert.equal(badDuration.code, "OFF_TABLE_MODE");

  const badRes = veo.validateRequest(validReq({ resolution: "1080p" }));
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, "OFF_TABLE_MODE");

  const badAspect = veo.validateRequest(validReq({ aspectRatio: "1:1" }));
  assert.equal(badAspect.ok, false);
  assert.equal(badAspect.code, "OFF_TABLE_MODE");
});

test("validateRequest rejects an unsupported conditioning mode and a missing conditioning image", () => {
  const badMode = veo.validateRequest(validReq({ conditioning: "end" }));
  assert.equal(badMode.ok, false);
  assert.equal(badMode.code, "UNSUPPORTED_CONDITIONING");
  assert.equal(badMode.field, "conditioning");

  // "start+end" needs both images; only start supplied.
  const missing = veo.validateRequest(
    validReq({ conditioning: "start+end", conditioningImages: { start: "C:\\s\\start.png" } }),
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "MISSING_CONDITIONING_IMAGE");
  assert.equal(missing.field, "conditioningImages");
});

test("validateRequest rejects fields the model cannot do — including combinations", () => {
  const seed = veo.validateRequest(validReq({ seed: 42 }));
  assert.equal(seed.ok, false);
  assert.equal(seed.field, "seed");

  // nativeLoop is unsupported on Veo, so ANY nativeLoop:true is rejected — a superset that covers
  // the design's "native loop together with end-frame conditioning" combination.
  const loop = veo.validateRequest(validReq({ nativeLoop: true }));
  assert.equal(loop.ok, false);
  assert.equal(loop.field, "nativeLoop");

  const noPrompt = veo.validateRequest(validReq({ prompt: "" }));
  assert.equal(noPrompt.ok, false);
  assert.equal(noPrompt.field, "prompt");

  const unknownModel = veo.validateRequest(validReq({ modelId: "veo-9-ultra" }));
  assert.equal(unknownModel.ok, false);
  assert.equal(unknownModel.field, "modelId");
});

// ── estimateCost: the pricing authority, an upper bound, never a silent default ──

test("estimateCost returns the mode table's upper bound", () => {
  const model = veo.info.models[0];
  for (const m of model.modes) {
    const est = veo.estimateCost(
      validReq({
        durationSec: m.durationSec,
        resolution: m.resolution,
        aspectRatio: m.aspectRatio,
      }),
    );
    assert.deepEqual(est, { currency: "USD", upperBoundUsd: m.usd, basis: "mode table" });
  }
});

test("estimateCost rejects an unknown mode rather than defaulting", () => {
  assert.throws(
    () => veo.estimateCost(validReq({ durationSec: 7 })),
    (e) => e.code === "OFF_TABLE_MODE",
  );
  assert.throws(
    () => veo.estimateCost(validReq({ modelId: "veo-9-ultra" })),
    (e) => e.code === "UNKNOWN_MODEL",
  );
});

// ── info block + registry ────────────────────────────────────────────────────

test("info advertises the contract's model facts", () => {
  assert.equal(veo.info.providerId, "google");
  const m = veo.info.models[0];
  assert.equal(m.id, "veo-3.1-fast-generate-preview");
  assert.equal(m.nativeFps, 24);
  assert.equal(m.billedOn, "success");
  assert.deepEqual(m.conditioning, ["start", "start+end"]);
  assert.equal(m.supports.nativeLoop, false);
  assert.equal(m.supports.seed, false);
  assert.equal(m.supports.negativePrompt, true);
  // 3 durations (4/6/8s — no 5s) x 2 aspect ratios, 720p only.
  assert.equal(m.modes.length, 6);
  assert.ok(m.modes.every((x) => x.resolution === "720p"));
  assert.ok(m.modes.every((x) => [4, 6, 8].includes(x.durationSec)));
  assert.equal(m.modes.filter((x) => x.aspectRatio === "9:16").length, 3);
  assert.deepEqual(veo.info.credentials, [{ env: "GEMINI_API_KEY", required: true }]);
});

test("the registry exposes providers by id and only the info shape", () => {
  assert.equal(getProvider("google"), veo);
  assert.equal(getProvider("nope"), undefined);
  assert.ok(Object.hasOwn(PROVIDERS, "google"));
  const listed = listProviders();
  assert.equal(listed.length, Object.keys(PROVIDERS).length);
  const google = listed.find((p) => p.providerId === "google");
  assert.equal(google.enabled, true);
  // The listing carries the info facts, never the adapter's functions.
  assert.equal(typeof google.submit, "undefined");
  assert.equal(google.models[0].id, "veo-3.1-fast-generate-preview");
});
