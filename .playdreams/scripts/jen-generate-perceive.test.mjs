// The generator side of a perception request: the exact transport body, the verbatim template,
// the strict raw-part check before any write, the prepared input built from the pinned source blob,
// the perception estimate on the ledger row and the billed actual. Mocked fetch only: no spend.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import { generate, shapeRequest } from "./jen-generate.mjs";
import { buildGenerateReq } from "./jen-generate-cli.mjs";
import { geminiImagePart } from "./jen-generate-gemini.mjs";
import {
  perceptionPart,
  preparePerception,
  preparePerceptionItems,
} from "./jen-generate-perceive.mjs";
import { enterBudgetProject } from "./lib/generator-spend-testkit.mjs";
import { freezeTransform, prepareInput } from "./perception-geometry.mjs";
import { referringPrompt } from "./perception-prompts.mjs";
import { encodePng } from "./png-codec.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

const NB3 = "gemini-nano-banana-3";
const pricing = resolveConfig(buildConfig({}), {}).costLedger.pricing;
const b64 = (b) => Buffer.from(b).toString("base64");
const rgbPng = (w, h, rgb = [0, 0, 0]) => {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i);
  return encodePng({ width: w, height: h, data, colorType: 2 });
};
const t16x9 = freezeTransform(1280, 720, "2K");
const perception = { mode: "depth", tier: "2K", thinking: "HIGH", transform: t16x9 };
const resp = (part, extra = {}) => ({ candidates: [{ content: { parts: [part] } }], ...extra });

test("transport: v1beta, IMAGE only, ratio + tier + OPAQUE, IMAGE_PNG, thinkingLevel HIGH", () => {
  const r = shapeRequest({
    backend: "google",
    model: NB3,
    size: "2048x2048",
    prompt: "TEMPLATE",
    perception,
    refs: [{ role: "background", mimeType: "image/png", base64: "QUJD" }],
  });
  assert.equal(
    r.url,
    `https://generativelanguage.googleapis.com/v1beta/models/${NB3}:generateContent`,
  );
  assert.deepEqual(r.body, {
    contents: [
      { parts: [{ text: "TEMPLATE" }, { inline_data: { mime_type: "image/png", data: "QUJD" } }] },
    ],
    generationConfig: {
      responseModalities: ["IMAGE"],
      imageConfig: { aspectRatio: "16:9", imageSize: "2K", background: "OPAQUE" },
      responseFormat: { image: { mimeType: "IMAGE_PNG" } },
      thinkingConfig: { thinkingLevel: "HIGH" },
    },
  });
  const text = JSON.stringify(r.body);
  assert.doesNotMatch(text, /maxOutputTokens|thinkingBudget/);
});

test("raw part: a JPEG part, a non-PNG behind image/png, or a wrong raster is refused", () => {
  const ok = { inlineData: { mimeType: "image/png", data: b64(rgbPng(2720, 1530)) } };
  assert.equal(perceptionPart(resp(ok), perception).mimeType, "image/png");
  assert.equal(
    geminiImagePart(resp(ok), perception).mimeType,
    "image/png",
    "routed when perception is set",
  );
  assert.equal(geminiImagePart(resp(ok)).mimeType, "image/png", "the plain reader reports it too");
  const jpeg = { inlineData: { mimeType: "image/jpeg", data: b64(rgbPng(2720, 1530)) } };
  assert.throws(() => perceptionPart(resp(jpeg), perception), /image\/jpeg, not image\/png/);
  const lie = {
    inlineData: { mimeType: "image/png", data: b64(Buffer.from("not a png at all, really")) },
  };
  assert.throws(() => perceptionPart(resp(lie), perception), /not a PNG/);
  const small = { inlineData: { mimeType: "image/png", data: b64(rgbPng(2717, 1530)) } };
  assert.throws(() => perceptionPart(resp(small), perception), /expected 2720x1530/);
  assert.throws(() => perceptionPart(resp({ text: "no" }), perception), /no image part/);
});

function liveDeps(json, calls, rows) {
  return {
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => json };
    },
    writeFile: async (p, bytes) => {
      calls.written = { p, bytes: Buffer.from(bytes) };
    },
    appendCost: (row) => {
      rows.push(row);
      return { eventId: "e1" };
    },
    appendRun: () => {},
    appendTelemetry: () => {},
    recordArt: () => ({}),
    readTaste: () => {
      throw new Error("a perception request must not read taste");
    },
    now: () => "T",
    sleep: async () => {},
  };
}

test("generate: the template verbatim, no preamble; nothing written on a bad part; actual billed", async () => {
  const calls = [];
  const rows = [];
  const map = rgbPng(2720, 1530, [255, 0, 0]);
  const usage = { promptTokenCount: 1500, candidatesTokenCount: 1680, thoughtsTokenCount: 4000 };
  const req = {
    backend: "google",
    model: NB3,
    size: "2048x2048",
    prompt: referringPrompt("the gem"),
    perception,
    refs: [
      {
        role: "background",
        mimeType: "image/png",
        base64: b64(rgbPng(2720, 1530, [128, 128, 128])),
      },
    ],
    background: "opaque",
    outPath: "/tmp/map.png",
    apiKey: "k",
    pricing,
    artDirection: { palette: ["#123456"] },
    label: "goblin",
  };
  const ok = { inlineData: { mimeType: "image/png", data: b64(map) } };
  const res = await generate(req, liveDeps(resp(ok, { usageMetadata: usage }), calls, rows));
  assert.equal(calls[0].body.contents[0].parts[0].text, referringPrompt("the gem"));
  assert.ok(calls.written.bytes.equals(map), "the provider's bytes, untouched");
  assert.equal(res.estCostUsd, 0.112455, "2K / HIGH perception estimate");
  assert.equal(rows.at(-1).actualCostUsd, 0.08265, "from usageMetadata, not the quote");
  const bad = [];
  const jpeg = { inlineData: { mimeType: "image/jpeg", data: b64(map) } };
  await assert.rejects(generate(req, liveDeps(resp(jpeg), bad, [])), /not image\/png/);
  assert.equal(bad.written, undefined, "nothing written");
});

test("prepare: the prepared PNG equals perception-geometry's output; a changed source is refused", () => {
  const src = encodePng({ width: 12, height: 10, data: Buffer.alloc(12 * 10 * 4, 200) });
  const sha = createHash("sha256").update(src).digest("hex");
  const t = freezeTransform(12, 10, "1K");
  const spec = {
    mode: "mask",
    tier: "1K",
    thinking: "MEDIUM",
    transform: t,
    prompt: "P",
    model: NB3,
    sourcePath: "src.png",
    source: { sha256: sha },
  };
  const read = (p) => (p === "spec.json" ? Buffer.from(JSON.stringify(spec)) : src);
  const { png } = preparePerception(spec, { read });
  const expect = encodePng({
    width: t.prepared.w,
    height: t.prepared.h,
    data: prepareInput(t, { width: 12, height: 10, data: Buffer.alloc(480, 200) }).rgba,
    colorType: 2,
  });
  assert.ok(png.equals(expect), "byte for byte");
  const [it] = preparePerceptionItems(
    [{ perceptionPath: "spec.json", outPath: "o.png", backend: "openai" }],
    { read },
  );
  assert.equal(it.backend, "google");
  assert.equal(it.prompt, "P");
  assert.equal(it.noTaste, true);
  assert.equal(it.refs.length, 1);
  assert.equal(it.refs[0].base64, png.toString("base64"));
  assert.throws(
    () => preparePerception({ ...spec, source: { sha256: "0".repeat(64) } }, { read }),
    /sha256/,
  );
  const req = buildGenerateReq(it, {
    generation: { backend: "google", gemini: {} },
    costLedger: { pricing },
  });
  assert.deepEqual(req.perception, it.perception);
});
