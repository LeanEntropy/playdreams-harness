// A10: an image EDIT that comes back on a different canvas (16:9 base -> 4:3 output, e.g. 1448x1086
// for a 1672x941 base) means the model redrew the subject. It is flagged as an early reject in the
// result and in the cost ledger instead of passing silently.

import assert from "node:assert/strict";
import { test } from "node:test";
import { generate } from "./jen-generate.mjs";
import { ASPECT_ONLY, canvasMismatch } from "./lib/edit-canvas.mjs";
import { enterBudgetProject } from "./lib/generator-spend-testkit.mjs";
import { encodePng } from "./png-codec.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

const png = (width, height) =>
  encodePng({ width, height, data: Buffer.alloc(width * height * 4, 200) });

async function run({ base, output, refs = true }) {
  const costs = [];
  const res = await generate(
    {
      backend: "openai",
      model: "gpt-image-2.5-flare",
      prompt: "same knight, raise the sword",
      size: "1536x1024",
      outPath: "/tmp/edit.png",
      pricing: {},
      declaredUnitCostUsd: 0,
      ...(refs
        ? { refs: [{ role: "character", base64: base.toString("base64"), mimeType: "image/png" }] }
        : {}),
    },
    {
      fetch: async () => ({
        ok: true,
        json: async () => ({ data: [{ b64_json: output.toString("base64") }] }),
      }),
      writeFile: async () => {},
      appendCost: (e) => costs.push(e),
      appendRun: () => {},
      now: () => "T",
      sleep: async () => {},
    },
  );
  return { res, costs };
}

test("canvasMismatch: same aspect at another scale is fine; a changed aspect is a mismatch", () => {
  assert.equal(canvasMismatch(png(32, 18), png(64, 36)), null);
  const m = canvasMismatch(png(209, 118), png(181, 136)); // 1672x941 -> 1448x1086, scaled by 1/8
  assert.ok(m);
  assert.match(m.reason, /aspect/);
  assert.equal(
    canvasMismatch(Buffer.from("not an image"), png(4, 4)),
    null,
    "unreadable -> no claim",
  );
});

test("an edit whose output canvas changed aspect is an early reject in result and ledger", async () => {
  const { res, costs } = await run({ base: png(32, 18), output: png(24, 18) });
  assert.equal(res.earlyReject?.reason, "canvas-mismatch");
  assert.deepEqual(res.earlyReject.base, { width: 32, height: 18 });
  assert.deepEqual(res.earlyReject.output, { width: 24, height: 18 });
  assert.equal(costs.length, 1);
  assert.equal(costs[0].outcome, "partial");
  assert.equal(costs[0].failReason, "canvas-mismatch");
  // The contract is ASPECT-ONLY, and the finding says so where a reader meets it.
  assert.match(res.earlyReject.detail, /aspect-only.*uniform rescale is accepted/);
});

test("the contract is aspect-only: a uniform resize (32x18 -> 64x36) is accepted, by design", () => {
  assert.equal(ASPECT_ONLY, true);
  assert.equal(canvasMismatch(png(32, 18), png(64, 36)), null);
  assert.equal(canvasMismatch(png(32, 18), png(16, 9)), null);
});

test("an edit that keeps the base's aspect, and a plain generation, pass unflagged", async () => {
  const same = await run({ base: png(32, 18), output: png(64, 36) });
  assert.equal(same.res.earlyReject, undefined);
  assert.equal(same.costs[0].outcome, "pass");
  const gen = await run({ output: png(24, 18), refs: false });
  assert.equal(gen.res.earlyReject, undefined);
  assert.equal(gen.costs[0].outcome, "pass");
});

// Fix round, finding 4: every ref-capable backend path returns its raw bytes, so a canvas-changing
// edit is caught on each, not only on openai. (comfyui-local takes no refs, so it cannot edit.)
const sink = {
  writeFile: async () => {},
  appendRun: () => {},
  now: () => "T",
  sleep: async () => {},
};
const baseRef = (b) => [{ role: "character", base64: b.toString("base64"), mimeType: "image/png" }];

test("the google path flags a canvas-changing edit", async () => {
  const costs = [];
  const out = png(24, 18);
  const res = await generate(
    {
      backend: "google",
      model: "gemini-3-pro-image",
      prompt: "same knight",
      size: "1024x1024",
      outPath: "/tmp/g.png",
      pricing: {},
      declaredUnitCostUsd: 0,
      refs: baseRef(png(32, 18)),
    },
    {
      ...sink,
      appendCost: (e) => costs.push(e),
      fetch: async () => ({
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ inline_data: { mime_type: "image/png", data: out.toString("base64") } }],
              },
            },
          ],
        }),
      }),
    },
  );
  assert.equal(res.earlyReject?.reason, "canvas-mismatch");
  assert.equal(costs[0].failReason, "canvas-mismatch");
});

test("the runcomfy edit path flags a canvas-changing edit", async () => {
  const costs = [];
  const out = png(24, 18);
  const fetch = async (url, opts) => {
    const u = String(url);
    if (opts?.method === "POST" && u.includes("/models/"))
      return { ok: true, json: async () => ({ request_id: "req-1" }) };
    if (u.includes("/status")) return { ok: true, json: async () => ({ status: "completed" }) };
    if (u.includes("/result"))
      return { ok: true, json: async () => ({ output: { image: "http://img/p" } }) };
    return { ok: true, arrayBuffer: async () => out };
  };
  const res = await generate(
    {
      backend: "runcomfy",
      model: "blackforestlabs/flux-2/dev/edit",
      prompt: "same knight",
      size: "1024x1024",
      outPath: "/tmp/r.png",
      apiBase: "http://rc",
      apiKey: "k",
      pricing: {},
      retryDelayMs: 0,
      refs: baseRef(png(32, 18)),
    },
    { ...sink, appendCost: (e) => costs.push(e), fetch },
  );
  assert.equal(res.earlyReject?.reason, "canvas-mismatch");
  assert.equal(costs[0].outcome, "partial");
});
