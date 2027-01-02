import assert from "node:assert/strict";
import { test } from "node:test";
import { OPENAI_IMAGE_MODEL_IDS } from "../jen-config.mjs";
import {
  OPENAI_PRICE_FAMILY,
  openaiCellUsd,
  outputTokens,
  perImageUsd,
  standardTable,
  validCustomSize,
} from "./openai-image-pricing.mjs";

// OpenAI's published gpt-image-2 per-image table (image generation guide, "Earlier GPT Image
// models", checked 2026-12-09). The calculator formula must reproduce it to the cent-tenth.
const PUBLISHED_GPT_IMAGE_2 = {
  "1024x1024": { low: 0.006, medium: 0.053, high: 0.211 },
  "1024x1536": { low: 0.005, medium: 0.041, high: 0.165 },
  "1536x1024": { low: 0.005, medium: 0.041, high: 0.165 },
};

test("the calculator formula reproduces OpenAI's published gpt-image-2 table", () => {
  const t = standardTable("gpt-image-2");
  for (const [size, row] of Object.entries(PUBLISHED_GPT_IMAGE_2))
    for (const [q, usd] of Object.entries(row))
      assert.equal(Math.round(t[size][q] * 1000) / 1000, usd, `${size}/${q}`);
});

test("token counts match the calculator for 2.5 and 2.6 (2.6 low/medium multipliers)", () => {
  assert.equal(outputTokens("gpt-image-2.5", 1024, 1024, "high"), 1756);
  assert.equal(outputTokens("gpt-image-2.6", 1024, 1024, "low"), 824); // ceil(196 * 4.2)
  assert.equal(outputTokens("gpt-image-2.6", 1024, 1024, "medium"), 1449); // ceil(439 * 3.3)
  assert.equal(outputTokens("gpt-image-2", 1024, 1024, "xhigh"), null, "gpt-image-2 has no xhigh");
});

test("auto and invalid sizes are unpriced", () => {
  assert.equal(perImageUsd("gpt-image-2.5", "1024x1024", "auto"), null);
  assert.equal(perImageUsd("gpt-image-2.5", "auto", "high"), null);
  for (const [w, h] of [
    [512, 512], // under 655,360 px
    [1000, 1000], // not multiples of 16
    [3840, 1024], // wider than 3:1
    [4096, 2048], // edge over 3840
  ])
    assert.equal(validCustomSize(w, h), false, `${w}x${h}`);
  assert.equal(validCustomSize(3840, 2160), true);
});

test("every OpenAI model id the harness knows bills as a calculator family", () => {
  for (const id of OPENAI_IMAGE_MODEL_IDS) assert.ok(OPENAI_PRICE_FAMILY[id], id);
});

test("openaiCellUsd prices custom sizes only through the pricing's own family map", () => {
  const table = { m: { "1024x1024": { high: 0.5 } } };
  assert.equal(openaiCellUsd(table, "m", "1024x1024", "high"), 0.5);
  assert.equal(openaiCellUsd(table, "m", "1536x864", "high"), undefined);
  const mapped = { ...table, openaiPriceFamily: { m: "gpt-image-2.5" } };
  assert.equal(openaiCellUsd(mapped, "m", "1536x864", "high"), 0.03234);
  assert.equal(openaiCellUsd(mapped, "m", "512x512", "high"), undefined);
});
