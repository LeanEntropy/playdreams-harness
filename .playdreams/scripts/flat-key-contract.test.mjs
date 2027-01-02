// The flat-key colour is a THREE-sided contract — config decides it, the PROMPT asks the model to
// paint it, and the KEYER strips it back out — and it only works while all three name the same hex.
// Every existing test held two of the three sides at a time: jen-remove-bg.test.mjs ties the
// resolver to the keyer, jen-config.test.mjs and jen-generate-cli.test.mjs assert distinct
// per-backend colours on the req FIELD (never on the resulting prompt text), and
// prompt-recipes.test.mjs exercises the bare default. So a cross-wired family map in
// buildGenerateReq would pass every one of them while the prompt named one colour and the keyer
// stripped another — which is exactly the silent total failure this pipeline has already hit once
// (JEN_FLATKEY_COLOR=#00FF00 painted green, the keyer stripped magenta, nothing was removed and the
// auto-crop found no margin).
//
// This drives all three sides from ONE config, through the real outbound request, for BOTH a
// non-default shared key and per-family overrides.

import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildConfig, flatKeyColorFor } from "./jen-config.mjs";
import { generate } from "./jen-generate.mjs";
import { buildGenerateReq } from "./jen-generate-cli.mjs";
import { removeBackground, resolveKeyColor } from "./jen-remove-bg.mjs";
import { enterBudgetProject, withHeldItem } from "./lib/generator-spend-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { promptFamily } from "./prompt-recipes.mjs";

enterBudgetProject(); // generate() holds every run to a real budget

// The prompt that actually goes out on the wire, per backend body shape.
async function sentPrompt(req) {
  let body = null;
  const png = encodePng({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) });
  const run = (r, deps) => withHeldItem(0.25, r, () => generate(r, deps)); // one model has no price
  await run(req, {
    fetch: async (url, opts) => {
      const u = String(url);
      // runcomfy is submit -> poll status -> poll result -> download; only the submit carries a body
      if (u.includes("/status")) return { ok: true, json: async () => ({ status: "completed" }) };
      if (u.includes("/result"))
        return { ok: true, json: async () => ({ output: { image: "http://img/p" } }) };
      if (!opts?.body) return { ok: true, arrayBuffer: async () => png };
      body = JSON.parse(opts.body);
      if (req.backend === "runcomfy")
        return { ok: true, json: async () => ({ request_id: "req-1" }) };
      if (req.backend === "google")
        return {
          ok: true,
          json: async () => ({
            candidates: [
              { content: { parts: [{ inline_data: { data: png.toString("base64") } }] } },
            ],
          }),
        };
      return { ok: true, json: async () => ({ data: [{ b64_json: png.toString("base64") }] }) };
    },
    writeFile: async () => {},
    appendCost: () => {},
    appendRun: () => {},
    now: () => "T",
    sleep: async () => {},
  });
  return req.backend === "google" ? body.contents[0].parts[0].text : body.prompt;
}

// A 4x4 image painted entirely in `hex` except one clearly non-key subject pixel.
function paintedWith(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const data = Buffer.alloc(4 * 4 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  const s = (1 * 4 + 1) * 4; // the subject at (1,1) — deliberately nothing like any key colour
  data[s] = 17;
  data[s + 1] = 200;
  data[s + 2] = 90;
  return encodePng({ width: 4, height: 4, data });
}

// Does the keyer, resolving its colour the same way, actually cut THIS painting to alpha?
async function keyedOut(hex, family, cfg, dir, tag) {
  const inPath = join(dir, `${tag}-in.png`);
  const outPath = join(dir, `${tag}-out.png`);
  writeFileSync(inPath, paintedWith(hex));
  await removeBackground(inPath, outPath, { family, cfg, crop: false });
  const png = decodePng(readFileSync(outPath));
  const at = (x, y) => png.data[(y * png.width + x) * 4 + 3];
  return { background: at(0, 0), subject: at(1, 1) };
}

// Every flat-key backend, with the family its prompt is shaped by and the config entry that owns
// its colour. The openai row is here because a NON-ALLOWLISTED openai model is a flat-key request
// too — its prompt family is still gpt-image-2, which is precisely why the family cannot decide this.
// Its model id is deliberately fictional: any id outside NATIVE_ALPHA_MODELS takes this path.
const BACKENDS = [
  { backend: "google", model: "gemini-3-pro-image", family: "nano-banana", entry: "gemini" },
  { backend: "runcomfy", model: "flux/dev", family: "flux", entry: "runcomfy" },
  { backend: "openai", model: "no-such-image-model", family: "gpt-image-2", entry: "gptImage2" },
];

// Two configurations that a bare-constant or cross-wired implementation would both get wrong.
const CONFIGS = [
  {
    name: "a non-default SHARED key (JEN_FLATKEY_COLOR)",
    cfg: () => buildConfig({ JEN_FLATKEY_COLOR: "#00FF00" }),
    expected: { gemini: "#00FF00", runcomfy: "#00FF00", gptImage2: "#00FF00" },
  },
  {
    name: "a PER-FAMILY override per backend",
    cfg: () => {
      const c = buildConfig({ JEN_FLATKEY_COLOR: "#00FF00" });
      c.generation.gemini.flatKeyColor = "#123456";
      c.generation.runcomfy.flatKeyColor = "#654321";
      c.generation.gptImage2.flatKeyColor = "#0000FF";
      return c;
    },
    expected: { gemini: "#123456", runcomfy: "#654321", gptImage2: "#0000FF" },
  },
];

for (const { name, cfg: mkCfg, expected } of CONFIGS)
  test(`flat-key contract: config -> prompt text -> keyer, with ${name}`, async () => {
    const cfg = mkCfg();
    const dir = makeTempDir("flatkey-");
    try {
      for (const { backend, model, family, entry } of BACKENDS) {
        const hex = expected[entry];
        const where = `${backend}/${family}`;
        // 0. the family map itself resolves to the colour this config assigns that backend
        assert.equal(flatKeyColorFor(family, cfg), hex, `${where}: config entry`);
        assert.equal(promptFamily({ backend, model }), family, `${where}: family`);

        // 1. the PROMPT that goes out names that exact colour
        const req = buildGenerateReq(
          { prompt: "a knight", outPath: join(dir, "a.png"), assetType: "sprite", backend, model },
          cfg,
        );
        assert.equal(req.flatKeyColor, hex, `${where}: req.flatKeyColor`);
        const prompt = await sentPrompt(req);
        assert.match(prompt, new RegExp(`solid ${hex} background`), `${where}: prompt text`);
        // and names NO other colour — a stale second hex in the prompt is as bad as a wrong one
        assert.deepEqual(
          [...new Set(prompt.match(/#[0-9A-Fa-f]{6}/g) ?? [])].filter((c) => c !== hex),
          [],
          `${where}: the prompt must name exactly one colour`,
        );

        // 2. the resolver hands the KEYER the same colour for the same family/config
        assert.equal(resolveKeyColor(undefined, { family, cfg }), hex, `${where}: resolveKeyColor`);

        // 3. and removal actually cuts that colour out, leaving the subject
        const alpha = await keyedOut(hex, family, cfg, dir, `${backend}`);
        assert.equal(alpha.background, 0, `${where}: the painted key must become alpha`);
        assert.equal(alpha.subject, 255, `${where}: the subject must survive`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

test("flat-key contract: the defringe FINISH despills the configured key, not a bare magenta", async () => {
  // The finish is the contract's fourth side: it must despill against the SAME resolved colour the
  // keyer strips. Under a green config a green-cast border fringe is despilled, while a pink pixel —
  // the default key's cast, but not this config's — is art and is left exactly as painted.
  const cfg = buildConfig({ JEN_FLATKEY_COLOR: "#00FF00" });
  const w = 8;
  const h = 6;
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      data.set(
        x === 0 ? [80, 200, 60, 255] : x < 5 ? [40, 90, 200, 255] : [0, 255, 0, 255],
        (y * w + x) * 4,
      );
  data.set([230, 70, 210, 255], (1 * w + 1) * 4); // a pink detail one pixel in from the border
  const dir = makeTempDir("flatkey-finish-");
  try {
    const inPath = join(dir, "in.png");
    const outPath = join(dir, "out.png");
    writeFileSync(inPath, encodePng({ width: w, height: h, data }));
    await removeBackground(inPath, outPath, { family: "nano-banana", cfg, crop: false });
    const out = decodePng(readFileSync(outPath)).data;
    const [r, g, b] = out.subarray(0, 3);
    assert.ok(g <= Math.max(r, b), `the green-cast fringe is despilled: ${[r, g, b]}`);
    assert.deepEqual([...out.subarray((1 * w + 1) * 4, (1 * w + 1) * 4 + 4)], [230, 70, 210, 255]);
    assert.equal(out[(0 * w + 6) * 4 + 3], 0, "the green ground is keyed out");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("flat-key contract: a WRONG colour is caught — the keyer strips nothing", async () => {
  // The negative half, so the assertions above cannot pass vacuously: paint what a bare-constant
  // implementation would paint (#FF00FF) while the config says #00FF00, and nothing is removed.
  const cfg = buildConfig({ JEN_FLATKEY_COLOR: "#00FF00" });
  const dir = makeTempDir("flatkey-neg-");
  try {
    const alpha = await keyedOut("#FF00FF", "nano-banana", cfg, dir, "mismatch");
    assert.equal(alpha.background, 255, "a mismatched key colour survives — nothing was removed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
