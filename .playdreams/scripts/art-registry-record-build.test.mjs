import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const png = () => encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 7) });

function record(input) {
  const root = makeTempDir("art-rec-build-");
  mkdirSync(join(root, "art"), { recursive: true });
  writeFileSync(join(root, "art/a.png"), png());
  const res = recordArt(root, { files: ["art/a.png"], ...input });
  assert.ok(res.artId, `not recorded: ${res.error}`);
  return loadIndex(root).records.get(res.artId);
}

test("source keeps url, license, attribution, author and note", () => {
  const source = {
    url: "https://host.test/tile.svg",
    license: "CC-BY 4.0",
    attribution: "Jane Doe",
    author: "J. Doe",
    note: "https://host.test/page",
  };
  const rec = record({ origin: "imported", source });
  assert.deepEqual(rec.source, source);
});

test("generator.params keeps the Blender rig: view, elevation, orthoScale (primitives only)", () => {
  const params = { size: 64, view: "iso8", elevation: 30, orthoScale: 2.5 };
  const generator = { tool: "blender-sprites", provider: "blender", model: "eevee", op: "render" };
  const rec = record({ origin: "rendered", generator: { ...generator, params } });
  assert.equal(rec.generator.params.view, "iso8");
  assert.equal(rec.generator.params.elevation, 30);
  assert.equal(rec.generator.params.orthoScale, 2.5);
  const nested = record({
    origin: "rendered",
    generator: { ...generator, params: { view: { evil: 1 }, orthoScale: [1] } },
  });
  assert.equal(nested.generator.params.view, null);
  assert.equal(nested.generator.params.orthoScale, null);
});

test("a non-generated record with no model and no prompt is exact", () => {
  const imported = { tool: "jen-fetch-web", provider: null, model: null, op: "import" };
  for (const origin of ["rendered", "derived", "imported", "hand-authored"]) {
    const rec = record({ origin, generator: imported, prompt: { user: null, sent: null } });
    assert.equal(rec.confidence, "exact", origin);
  }
  assert.equal(record({ origin: "imported", generator: imported }).confidence, "exact");
});

test("a non-generated record with an inexact ref is still partial", () => {
  const rec = record({ origin: "derived", refs: [{ role: "src", url: "https://host.test/x" }] });
  assert.equal(rec.confidence, "partial");
});

test("a generation with a null model or a null prompt.sent is partial", () => {
  const g = { tool: "jen-generate", provider: "openai", op: "generate" };
  const noModel = record({ origin: "generated", generator: g, prompt: { user: "u", sent: "s" } });
  assert.equal(noModel.confidence, "partial");
  const noSent = record({
    origin: "generated",
    generator: { ...g, model: "m1" },
    prompt: { user: "u", sent: null },
  });
  assert.equal(noSent.confidence, "partial");
});

test("comfyui-local: a generation whose prompt.sent is null stays partial", () => {
  const workflow = { 1: { inputs: { ckpt_name: "sdxl.safetensors" } } };
  const rec = record({
    origin: "generated",
    generator: { tool: "jen-generate", provider: "comfyui-local", op: "generate" },
    prompt: { user: "u", sent: null },
    workflow,
  });
  assert.equal(rec.generator.model, "sdxl.safetensors");
  assert.equal(rec.confidence, "partial");
});
