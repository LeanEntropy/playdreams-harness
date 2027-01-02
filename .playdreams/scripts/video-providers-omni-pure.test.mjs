// The pure surface of the Omni adapter: the fixed magenta suffix, request validation (every
// off-table combination and unsupported field rejected, never ignored), the cost upper bound,
// and the registry shape the UI reads. No network, no fixtures — these functions never touch it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { USAGE, USAGE_USD } from "./lib/omni-net-fixtures.mjs";
import { getProvider, listProviders, PROVIDERS } from "./video-providers/index.mjs";
import * as omni from "./video-providers/omni.mjs";
import { measuredCost } from "./video-providers/omni-modes.mjs";
import {
  appendMagentaSuffix,
  hasMagentaSuffix,
  MAGENTA_PROMPT_SUFFIX,
} from "./video-providers/prompt-suffix.mjs";

// A request that passes validation, cloned-and-overridden per case.
function validReq(overrides = {}) {
  return {
    providerId: "google",
    modelId: "gemini-omni-1.2-flash",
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
  const model = omni.info.models[0];
  for (const m of model.modes) {
    const r = omni.validateRequest(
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
  const badDuration = omni.validateRequest(validReq({ durationSec: 7 }));
  assert.equal(badDuration.ok, false);
  assert.equal(badDuration.code, "OFF_TABLE_MODE");

  const badRes = omni.validateRequest(validReq({ resolution: "1080p" }));
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, "OFF_TABLE_MODE");

  const badAspect = omni.validateRequest(validReq({ aspectRatio: "1:1" }));
  assert.equal(badAspect.ok, false);
  assert.equal(badAspect.code, "OFF_TABLE_MODE");
});

test("validateRequest rejects an unsupported conditioning mode and a missing conditioning image", () => {
  const badMode = omni.validateRequest(validReq({ conditioning: "end" }));
  assert.equal(badMode.ok, false);
  assert.equal(badMode.code, "UNSUPPORTED_CONDITIONING");
  assert.equal(badMode.field, "conditioning");

  // "start+end" needs both images; only start supplied.
  const missing = omni.validateRequest(
    validReq({ conditioning: "start+end", conditioningImages: { start: "C:\\s\\start.png" } }),
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "MISSING_CONDITIONING_IMAGE");
  assert.equal(missing.field, "conditioningImages");
});

test("validateRequest rejects fields the model cannot do — including combinations", () => {
  const seed = omni.validateRequest(validReq({ seed: 42 }));
  assert.equal(seed.ok, false);
  assert.equal(seed.field, "seed");

  // nativeLoop is unsupported on Omni, so ANY nativeLoop:true is rejected — a superset that covers
  // the design's "native loop together with end-frame conditioning" combination.
  const loop = omni.validateRequest(validReq({ nativeLoop: true }));
  assert.equal(loop.ok, false);
  assert.equal(loop.field, "nativeLoop");

  const negative = omni.validateRequest(validReq({ negativePrompt: "no blur" }));
  assert.equal(negative.ok, false);
  assert.equal(negative.field, "negativePrompt");

  const noPrompt = omni.validateRequest(validReq({ prompt: "" }));
  assert.equal(noPrompt.ok, false);
  assert.equal(noPrompt.field, "prompt");

  const unknownModel = omni.validateRequest(validReq({ modelId: "gemini-omni-9" }));
  assert.equal(unknownModel.ok, false);
  assert.equal(unknownModel.field, "modelId");
});

// ── estimateCost: the pricing authority, an upper bound, never a silent default ──

test("estimateCost returns the mode table's upper bound", () => {
  const model = omni.info.models[0];
  for (const m of model.modes) {
    const est = omni.estimateCost(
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
    () => omni.estimateCost(validReq({ durationSec: 7 })),
    (e) => e.code === "OFF_TABLE_MODE",
  );
  assert.throws(
    () => omni.estimateCost(validReq({ modelId: "gemini-omni-9" })),
    (e) => e.code === "UNKNOWN_MODEL",
  );
});

test("a clip reserves its video price plus $0.05, rounded up to a cent", () => {
  const at = (durationSec) => omni.estimateCost(validReq({ durationSec })).upperBoundUsd;
  assert.deepEqual([3, 4, 5, 6, 8, 10].map(at), [0.26, 0.33, 0.4, 0.47, 0.61, 0.75]);
  for (const s of [3, 4, 5, 6, 8, 10]) assert.ok(at(s) >= s * 5792 * 12e-6 + 0.05);
});

// ── measuredCost: the real price, or null and why ─────────────────────────────────

const costOf = (usage, sec = 4) => measuredCost(usage, sec).usd;

test("the reported tokens are priced by kind; without a split all output counts as video", () => {
  assert.equal(costOf(USAGE), USAGE_USD);
  const { output_tokens_by_modality: _m, ...unsplit } = USAGE;
  assert.equal(costOf(unsplit), 0.282516);
  const { total_thought_tokens: _t, ...silent } = USAGE;
  assert.equal(costOf(silent), 0.280416, "thinking may be absent");
});

test("figures that do not add up give no price, so the reserved amount is booked", () => {
  for (const bad of [
    null,
    undefined,
    {},
    "x",
    { ...USAGE, total_input_tokens: 0 },
    { ...USAGE, total_output_tokens: 0 },
    { ...USAGE, total_output_tokens: -5 },
    { ...USAGE, total_output_tokens: "23268" },
    { ...USAGE, total_output_tokens: 1e12 },
    { ...USAGE, total_thought_tokens: 1.5 },
    { ...USAGE, total_output_tokens: 100 },
    { ...USAGE, output_tokens_by_modality: [{ modality: "video" }] },
    { ...USAGE, output_tokens_by_modality: [null] },
    { ...USAGE, output_tokens_by_modality: [{ modality: "text", tokens: 23268 }] },
  ])
    assert.equal(costOf(bad), null, JSON.stringify(bad));
});

test("figures that do not fit the ordered clip give no price, and the reason is told", () => {
  const says = (usage, sec, why) => {
    const r = measuredCost(usage, sec);
    assert.equal(r.usd, null);
    assert.match(r.note, why);
    assert.match(r.note, /reserved price is booked/);
  };
  says({ total_input_tokens: 1, total_output_tokens: 1 }, 4, /1 video tokens .* about 23168/);
  says({ total_input_tokens: 1e6, total_output_tokens: 1e6 }, 4, /1000000 video tokens/);
  says(USAGE, 10, /23168 video tokens where 10 s/);
  says(USAGE, undefined, /length .* not known/);
  says({ ...USAGE, total_input_tokens: 5 }, 4, /5 input tokens/);
  says({ ...USAGE, total_input_tokens: 900_000 }, 4, /900000 input tokens/);
  says({ ...USAGE, total_thought_tokens: 500_000 }, 4, /500100 text and thinking tokens/);
  assert.deepEqual(measuredCost(USAGE, 4), { usd: USAGE_USD });
});

// ── info block + registry ────────────────────────────────────────────────────

test("info advertises the contract's model facts", () => {
  assert.equal(omni.info.providerId, "google");
  const m = omni.info.models[0];
  assert.equal(m.id, "gemini-omni-1.2-flash");
  assert.equal(m.nativeFps, 24);
  assert.equal(m.billedOn, "success-or-failure");
  assert.deepEqual(m.conditioning, ["start", "start+end"]);
  assert.equal(m.supports.nativeLoop, false);
  assert.equal(m.supports.seed, false);
  assert.equal(m.supports.negativePrompt, false);
  // 6 durations x 2 aspect ratios, 720p only; never over 10 s, the limit with an end frame.
  assert.equal(m.modes.length, 12);
  assert.ok(m.modes.every((x) => x.resolution === "720p"));
  assert.ok(m.modes.every((x) => [3, 4, 5, 6, 8, 10].includes(x.durationSec)));
  assert.equal(m.modes.filter((x) => x.aspectRatio === "9:16").length, 6);
  assert.deepEqual(omni.info.credentials, [{ env: "GEMINI_API_KEY", required: true }]);
});

test("the registry exposes providers by id and only the info shape", () => {
  assert.equal(getProvider("google"), omni);
  assert.equal(getProvider("nope"), undefined);
  assert.ok(Object.hasOwn(PROVIDERS, "google"));
  const listed = listProviders();
  assert.equal(listed.length, Object.keys(PROVIDERS).length);
  const google = listed.find((p) => p.providerId === "google");
  assert.equal(google.enabled, true);
  // The listing carries the info facts, never the adapter's functions.
  assert.equal(typeof google.submit, "undefined");
  assert.equal(google.models[0].id, "gemini-omni-1.2-flash");
});
