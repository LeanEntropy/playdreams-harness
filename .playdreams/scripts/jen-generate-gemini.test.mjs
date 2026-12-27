// Nano Banana 3 on the google transport: the v1beta URL with an explicit background on every
// request, Google's real output sizes, the final (non-thought) image, and the billed cost from
// usageMetadata. Mocked fetch only; no network, no spend.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import { generate, shapeRequest } from "./jen-generate.mjs";
import { geminiImagePart, googleSizeFor } from "./jen-generate-gemini.mjs";
import { enterBudgetProject } from "./lib/generator-spend-testkit.mjs";
import { googleActualUsd, googleQuoteUsd } from "./lib/google-image-pricing.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

const NB3 = "gemini-nano-banana-3";
const V1BETA = `https://generativelanguage.googleapis.com/v1beta/models/${NB3}:generateContent`;
const pricing = resolveConfig(buildConfig({}), {}).costLedger.pricing;

// A 4x4 PNG: alpha 0 everywhere but a 2x2 opaque centre (or fully opaque); `haze` puts a faint
// alpha-20 pixel in the corner, like the grey haze Nano Banana 3 left in the live run.
function png(transparent, haze = false) {
  const data = Buffer.alloc(4 * 4 * 4);
  for (let i = 0; i < 16; i++) {
    const x = i % 4;
    const y = Math.floor(i / 4);
    const inside = x >= 1 && x <= 2 && y >= 1 && y <= 2;
    data.set([200, 50, 50, transparent && !inside ? (haze && i === 0 ? 20 : 0) : 255], i * 4);
  }
  return encodePng({ width: 4, height: 4, data });
}
const b64 = (buf) => Buffer.from(buf).toString("base64");
const shape = (over) =>
  shapeRequest({ backend: "google", model: NB3, size: "1024x1024", prompt: "a coin", ...over });

test("a native-alpha request goes to v1beta with background TRANSPARENT", () => {
  const r = shape({ background: "transparent" });
  assert.equal(r.url, V1BETA);
  assert.equal(r.body.generationConfig.imageConfig.background, "TRANSPARENT");
  // The configured apiBase is the same v1beta route.
  const cfgBase = buildConfig({}).generation.gemini.apiBase;
  assert.equal(shape({ background: "transparent", apiBase: cfgBase }).url, V1BETA);
});

test("every other NB3 request says OPAQUE, never an implicit AUTO", () => {
  assert.equal(
    shape({ background: "opaque" }).body.generationConfig.imageConfig.background,
    "OPAQUE",
  );
  assert.equal(shape({}).body.generationConfig.imageConfig.background, "OPAQUE");
  // An opaque edit whose input is an RGBA cutout still asks for an opaque result.
  const edit = shape({
    background: "opaque",
    refs: [{ role: "object", mimeType: "image/png", base64: b64(png(true)) }],
  });
  assert.equal(edit.body.generationConfig.imageConfig.background, "OPAQUE");
  assert.equal(edit.body.contents[0].parts.length, 2);
});

test("NB3 asks for PNG output: unset, its opaque images come back as JPEG", () => {
  const png = { image: { mimeType: "IMAGE_PNG" } };
  assert.deepEqual(shape({ background: "opaque" }).body.generationConfig.responseFormat, png);
  assert.deepEqual(shape({ background: "transparent" }).body.generationConfig.responseFormat, png);
  const pro = shape({ model: "gemini-3-pro-image", size: "1024x1024" });
  assert.equal(pro.body.generationConfig.responseFormat, undefined);
});

test("other google models keep their route and send no background", () => {
  for (const model of ["gemini-3-pro-image", "gemini-nano-banana-2.1", "gemini-3.1-flash-image"]) {
    const r = shape({ model, background: "transparent" });
    assert.equal(
      r.url,
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    );
    assert.equal(r.body.generationConfig.imageConfig.background, undefined, model);
  }
});

test("sizes map to Google's aspect ratio and tier; an unlisted size is refused", () => {
  const cfg = (size, model = NB3) => shape({ size, model }).body.generationConfig.imageConfig;
  assert.deepEqual(cfg("832x1248"), { aspectRatio: "2:3", imageSize: "1K", background: "OPAQUE" });
  assert.deepEqual(cfg("1248x832"), { aspectRatio: "3:2", imageSize: "1K", background: "OPAQUE" });
  assert.deepEqual(cfg("2048x2048"), { aspectRatio: "1:1", imageSize: "2K", background: "OPAQUE" });
  assert.deepEqual(cfg("1664x2496"), { aspectRatio: "2:3", imageSize: "2K", background: "OPAQUE" });
  assert.deepEqual(cfg("848x1264", "gemini-3-pro-image"), { aspectRatio: "2:3", imageSize: "1K" });
  assert.throws(() => cfg("1024x1536"), /does not take size 1024x1536/);
  assert.throws(() => cfg("2048x2048", "gemini-3-pro-image"), /does not take size 2048x2048/);
});

test("the shared portrait/landscape labels resolve to each model's own 1K size", () => {
  assert.equal(googleSizeFor(NB3, "1024x1536"), "832x1248");
  assert.equal(googleSizeFor(NB3, "1536x1024"), "1248x832");
  assert.equal(googleSizeFor("gemini-3-pro-image", "1024x1536"), "848x1264");
  assert.equal(googleSizeFor(NB3, "2048x2048"), "2048x2048");
  assert.equal(googleSizeFor("gemini-3.1-flash-lite-image", "1024x1536"), "1024x1536");
});

test("the final image is the last non-thought image part", () => {
  const json = {
    candidates: [
      {
        content: {
          parts: [
            { inlineData: { data: "THOUGHT" }, thought: true },
            { text: "here you go" },
            { inlineData: { data: "FINAL" } },
          ],
        },
      },
    ],
  };
  assert.deepEqual(geminiImagePart(json), { data: "FINAL", text: "here you go" });
  assert.equal(geminiImagePart({ candidates: [] }).data, null);
});

test("quote = image output + estimated input and thinking tokens; actual = usageMetadata", () => {
  const e = pricing[NB3];
  const est = pricing.googleEstimate;
  const tokens = (est.promptTokens * 1.5 + est.thinkingTokens * 7.5) / 1e6;
  assert.equal(
    googleQuoteUsd(e, "1024x1024", { estimate: est }),
    Math.round((0.0336 + tokens) * 1e6) / 1e6,
  );
  assert.equal(
    googleQuoteUsd(e, "2048x2048", { estimate: est }),
    Math.round((0.0504 + tokens) * 1e6) / 1e6,
  );
  const withRef = googleQuoteUsd(e, "1024x1024", { refCount: 1, estimate: est });
  assert.equal(withRef, Math.round((0.0336 + tokens + (1120 * 1.5) / 1e6) * 1e6) / 1e6);
  const usage = {
    promptTokenCount: 400,
    candidatesTokenCount: 1120,
    candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }],
    thoughtsTokenCount: 900,
  };
  // 400 x 1.50 + 1,120 x 30 + 900 x 7.50, per 1M.
  assert.equal(googleActualUsd(e, usage), 0.04095);
  // No breakdown: candidates priced as image tokens, never dropped.
  assert.equal(googleActualUsd(e, { candidatesTokenCount: 1000 }), 0.03);
  assert.equal(googleActualUsd(e, null), null);
});

function liveDeps(parts, usageMetadata, rows, calls) {
  return {
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        json: async () => ({ candidates: [{ content: { parts } }], usageMetadata }),
      };
    },
    writeFile: async (p, bytes) => {
      calls.written = { p, bytes: Buffer.from(bytes) };
    },
    appendCost: (row) => {
      rows.push(row);
      return { eventId: "e1" };
    },
    appendRun: () => {},
    appendEvent: () => {},
    now: () => "T",
    sleep: async () => {},
  };
}

test("live NB3 sprite: TRANSPARENT sent, final RGBA PNG written, billed cost recorded", async () => {
  const rows = [];
  const calls = [];
  const usage = {
    promptTokenCount: 400,
    candidatesTokenCount: 1120,
    candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }],
    thoughtsTokenCount: 900,
  };
  const parts = [
    { inlineData: { mimeType: "image/png", data: b64(png(false)) }, thought: true },
    { inlineData: { mimeType: "image/png", data: b64(png(true, true)) } },
  ];
  const res = await generate(
    {
      backend: "google",
      model: NB3,
      prompt: "a gold coin",
      size: "832x1248",
      assetType: "sprite",
      outPath: "/tmp/nb3.png",
      apiKey: "k",
      pricing,
      noTaste: true,
    },
    liveDeps(parts, usage, rows, calls),
  );
  assert.equal(calls[0].url, V1BETA);
  assert.deepEqual(calls[0].body.generationConfig.imageConfig, {
    aspectRatio: "2:3",
    imageSize: "1K",
    background: "TRANSPARENT",
  });
  assert.doesNotMatch(calls[0].body.contents[0].parts[0].text, /#FF00FF|solid .* background/i);
  assert.equal(res.needsBgRemoval, false);
  assert.equal(res.actualCostUsd, 0.04095);
  assert.equal(rows.at(-1).actualCostUsd, 0.04095);
  // The thought image (fully opaque) was skipped; the written file is the final cutout, with the
  // profile's alpha floor clearing the faint haze.
  const out = decodePng(calls.written.bytes);
  assert.ok(!out.data.some((v, i) => i % 4 === 3 && v > 0 && v < 48), "haze cleared");
  assert.ok(out.data.some((v, i) => i % 4 === 3 && v === 0));
  assert.ok(out.data.some((v, i) => i % 4 === 3 && v === 255));
});

test("live NB3: an opaque reply to a transparent request is written and flagged, not keyed", async () => {
  const rows = [];
  const calls = [];
  const errors = [];
  const orig = console.error;
  console.error = (m) => errors.push(String(m));
  try {
    const res = await generate(
      {
        backend: "google",
        model: NB3,
        prompt: "a gold coin",
        size: "1024x1024",
        background: "transparent",
        outPath: "/tmp/nb3o.png",
        apiKey: "k",
        pricing,
        noTaste: true,
      },
      liveDeps([{ inlineData: { data: b64(png(false)) } }], null, rows, calls),
    );
    assert.equal(res.needsBgRemoval, false);
    assert.equal(res.actualCostUsd, undefined); // no usage reported: the quote stands
  } finally {
    console.error = orig;
  }
  assert.ok(errors.some((m) => /fully opaque/.test(m)));
});

test("live NB3: a reply with no image fails and is still billed", async () => {
  const rows = [];
  await assert.rejects(
    generate(
      {
        backend: "google",
        model: NB3,
        prompt: "x",
        size: "1024x1024",
        outPath: "/tmp/nb3n.png",
        apiKey: "k",
        pricing,
        noTaste: true,
      },
      liveDeps([{ text: "blocked" }], null, rows, []),
    ),
    /Gemini returned no image \(text: blocked\)/,
  );
  // The provider answered, so it billed: its own figure when it gave one, else the estimate.
  const row = rows.at(-1);
  assert.ok((row.actualCostUsd ?? row.estCostUsd) > 0);
});
