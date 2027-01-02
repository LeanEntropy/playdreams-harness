import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runBatch } from "./jen-generate-cli.mjs";
import {
  characterForKey,
  characterSheetNames,
  enforceCharacterRoute,
  enforcePaintedText,
  inferModelBackend,
  paintedTextOf,
  qaGenerated,
} from "./jen-generate-guards.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

test("a quoted literal with a text cue is words to paint; a quote without one is not", () => {
  assert.equal(paintedTextOf('a wooden sign that says "OPEN"'), "OPEN");
  assert.equal(paintedTextOf('game logo with the title "Star Rush"'), "Star Rush");
  assert.equal(paintedTextOf('a "cozy" cottage at dusk, warm light'), null);
  assert.equal(paintedTextOf('a knight in "gothic" armour, idle pose'), null);
});

test("a quoted literal is words to paint; apostrophes and letterless quotes are not", () => {
  assert.equal(paintedTextOf('a shop sign reading "OPEN", warm light'), "OPEN");
  assert.equal(paintedTextOf("title card “Star Rush” in gold"), "Star Rush");
  assert.equal(paintedTextOf("the knight's shield, 3/4 view"), null);
  assert.equal(paintedTextOf('a 12" ruler and a 6" ruler'), null);
});

test("painted text is refused with the text-overlay route, unless explicitly allowed", () => {
  const item = { label: "card", prompt: 'a banner that says "Play Now"' };
  assert.throws(() => enforcePaintedText([item]), /text-overlay/);
  assert.doesNotThrow(() => enforcePaintedText([{ ...item, allowPaintedText: true }]));
});

test("a label naming a character with a sheet must go through --character", () => {
  const names = ["hero", "hero-dark"];
  assert.equal(characterForKey("hero-dark-walk", names), "hero-dark");
  assert.equal(characterForKey("hero_idle", names), "hero");
  assert.equal(characterForKey("heroic-banner", names), null);
  assert.throws(() => enforceCharacterRoute([{ label: "hero-run" }], names), /--character hero/);
  assert.doesNotThrow(() =>
    enforceCharacterRoute([{ label: "hero-run", character: "hero" }], names),
  );
  assert.doesNotThrow(() => enforceCharacterRoute([{ label: "crate" }], names));
});

test("sheet names come from the character-sheet files", () => {
  const root = makeTempDir("guards-");
  try {
    mkdirSync(join(root, ".playdreams/var/jen"), { recursive: true });
    writeFileSync(join(root, ".playdreams/var/jen/character-sheet-hero.json"), "{}");
    writeFileSync(join(root, ".playdreams/var/jen/art-direction.json"), "{}");
    assert.deepEqual(characterSheetNames(root), ["hero"]);
    assert.deepEqual(characterSheetNames(join(root, "none")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function square(alpha) {
  const w = 16;
  const data = Buffer.alloc(w * w * 4);
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      const inside = x >= 4 && x < 12 && y >= 4 && y < 12;
      data.set([200, 40, 40, inside || !alpha ? 255 : 0], (y * w + x) * 4);
    }
  return encodePng({ width: w, height: w, data });
}

test("a generated image is graded against its alpha strategy; no PNG means nothing graded", () => {
  const root = makeTempDir("guards-qa-");
  try {
    const cut = join(root, "sprite.png");
    const flat = join(root, "icon.png");
    writeFileSync(cut, square(true));
    writeFileSync(flat, square(false));
    assert.equal(qaGenerated({ assetType: "sprite", backend: "google" }, cut).status, "pass");
    assert.equal(qaGenerated({ assetType: "icon" }, flat).status, "pass");
    assert.equal(qaGenerated({ assetType: "icon" }, cut).status, "fail");
    assert.equal(qaGenerated({ assetType: "icon" }, join(root, "missing.png")), null);
    assert.equal(qaGenerated({ assetType: "icon" }, join(root, "x.jpeg")), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runBatch fails an item whose image fails QA and keeps the path", async () => {
  const cfg = { generation: { backend: "comfyui-local" }, costLedger: {} };
  const s = await runBatch([{ prompt: "p", outPath: "a.png", label: "a" }], cfg, {
    declaredUnitCostUsd: 0,
    generate: async () => ({ imagePath: "a.png" }),
    qa: () => ({ status: "fail", reason: "halo" }),
  });
  assert.equal(s.failed, 1);
  assert.match(s.results[0].error, /asset QA failed \(kept at a\.png.*halo/);
});

// A08: `it.backend || defaultBackend` sent a gpt-image model to RunComfy, which drops the refs.
test("inferModelBackend: a gpt-image-* model with no backend goes to openai", () => {
  const [it] = inferModelBackend([{ model: "gpt-image-2.5-flare", prompt: "p", refs: [{}] }]);
  assert.equal(it.backend, "openai");
  const [plain] = inferModelBackend([{ model: "flux/dev", prompt: "p" }]);
  assert.equal(plain.backend, undefined, "a non-gpt-image model keeps the configured default");
  const [kept] = inferModelBackend([{ model: "gpt-image-2.5-flare", backend: "openai" }]);
  assert.equal(kept.backend, "openai");
});

test("inferModelBackend: an explicit backend that cannot serve a gpt-image model is refused", () => {
  assert.throws(
    () => inferModelBackend([{ model: "gpt-image-2.5-flare", backend: "runcomfy" }]),
    /gpt-image-2\.5-flare is an OpenAI model.*--backend runcomfy/,
  );
});

// Fix round, finding 5: runBatch dropped the generator's earlyReject, so a redrawn edit read as a
// clean ok in the batch JSON. It is carried per item; the item stays ok and nothing is retried.
test("runBatch keeps an item's earlyReject in its result, still ok, generated once", async () => {
  const cfg = { generation: { backend: "comfyui-local" }, costLedger: {} };
  const earlyReject = {
    reason: "canvas-mismatch",
    base: { width: 32, height: 18 },
    output: { width: 24, height: 18 },
    detail: "aspect changed",
  };
  let calls = 0;
  const s = await runBatch([{ prompt: "p", outPath: "a.png", label: "a" }], cfg, {
    declaredUnitCostUsd: 0,
    generate: async () => {
      calls++;
      return { imagePath: "a.png", earlyReject };
    },
    qa: () => null,
  });
  assert.equal(calls, 1);
  assert.equal(s.passed, 1);
  assert.equal(s.results[0].ok, true);
  assert.deepEqual(s.results[0].earlyReject, earlyReject);
});
