import { strict as assert } from "node:assert";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { auditImage, classifyPixel } from "./art-crop-audit.mjs";
import {
  CANVAS_H,
  CANVAS_W,
  creamMean,
  EDGE_MARGIN,
  faceFromCrop,
  floodOutside,
  keyFace,
  localMax,
  parseArgs,
  resample,
  run,
} from "./art-face-key.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const CREAM = [243, 241, 232];
const NAVY = [45, 65, 109];
const RIM = [28, 60, 37];

/**
 * A synthetic swept crop: a cream face filling its own bbox, dark rim in the rounded corners, and
 * a navy glyph inset from the edge. `hole` punches a cream pocket inside the glyph — 中 白 西 四 五
 * all enclose one, and it must stay transparent rather than becoming ink.
 */
function crop(w, h, { hole = false, highlight = false } = {}) {
  const data = new Uint8Array(w * h * 4);
  const put = (x, y, c) => data.set([...c, 255], (y * w + x) * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const corner = (x < 4 || x >= w - 4) && (y < 4 || y >= h - 4);
      put(x, y, corner ? RIM : CREAM);
    }
  for (let y = 12; y < h - 12; y++) for (let x = 12; x < w - 12; x++) put(x, y, NAVY);
  if (hole) for (let y = 20; y < h - 20; y++) for (let x = 20; x < w - 20; x++) put(x, y, CREAM);
  if (highlight) for (let x = 6; x < w - 6; x++) put(x, 6, [255, 255, 255]);
  return { width: w, height: h, data };
}

test("THE CREAM MEAN IS THE CROP'S OWN, and a crop with no tile face is refused", () => {
  const m = creamMean(crop(60, 72).data, 60, 72);
  assert.ok(Math.abs(m.r - CREAM[0]) < 2 && Math.abs(m.g - CREAM[1]) < 2);
  const solid = { width: 4, height: 4, data: new Uint8Array(64).fill(0) };
  assert.throws(() => creamMean(solid.data, 4, 4), /not a tile face/);
});

test("THE FLOOD REACHES THE CORNER RIM AND NEVER THE GLYPH", () => {
  const c = crop(60, 72);
  const out = floodOutside(c.data, 60, 72);
  assert.equal(out[0], 1, "a corner rim pixel is outside the face");
  assert.equal(out[36 * 60 + 30], 0, "the glyph is enclosed by cream and is never outside");
});

test("THE ENCLOSED POCKET OF 中 白 西 四 五 STAYS TRANSPARENT", () => {
  const keyed = keyFace(crop(60, 72, { hole: true }));
  const at = (x, y) => keyed.data[(y * 60 + x) * 4 + 3];
  assert.equal(at(30, 36), 0, "the pocket inside the stroke is cream, so it is a hole not ink");
  assert.equal(at(30, 15), 255, "the stroke itself is ink");
});

test("A SPECULAR TOP EDGE IS NOT INK — no observed mahjong ink is brighter than the face", () => {
  const keyed = keyFace(crop(60, 72, { highlight: true }));
  assert.equal(keyed.data[(6 * 60 + 30) * 4 + 3], 0);
});

test("THE EDGE MARGIN CLEARS THE FACE'S OWN RIM without reaching an inset glyph", () => {
  const keyed = keyFace(crop(60, 72));
  const margin = Math.round(EDGE_MARGIN * 60);
  assert.ok(margin >= 2 && margin < 12, "the margin must stay well inside the glyph's inset");
  for (let x = 0; x < 60; x++) assert.equal(keyed.data[(1 * 60 + x) * 4 + 3], 0);
});

test("COVERAGE IS LOCAL: a stroke interior is opaque, not a wash of half-alpha", () => {
  const keyed = keyFace(crop(60, 72));
  let opaque = 0,
    partial = 0;
  for (let i = 0; i < 60 * 72; i++) {
    const a = keyed.data[i * 4 + 3];
    if (a >= 250) opaque += 1;
    else if (a > 0) partial += 1;
  }
  assert.ok(
    opaque > partial * 2,
    `stroke interiors must saturate (opaque ${opaque}, partial ${partial})`,
  );
});

test("A KEYED FACE HOLDS NO OTHER SLOT'S PIXELS — the whole point, measured by the auditor", () => {
  const keyed = keyFace(crop(60, 72, { hole: true }));
  const a = auditImage(keyed);
  assert.equal(a.foreign, 0, `art-crop-audit found ${JSON.stringify(a.bySlot)} in a keyed face`);
  assert.equal(
    classifyPixel(
      keyed.data[(15 * 60 + 30) * 4],
      keyed.data[(15 * 60 + 30) * 4 + 1],
      keyed.data[(15 * 60 + 30) * 4 + 2],
    ),
    null,
  );
});

test("RESAMPLING IS PREMULTIPLIED, so a transparent pixel's colour never bleeds into ink", () => {
  const data = new Uint8Array(2 * 1 * 4);
  data.set([255, 0, 0, 0], 0); // transparent red — the colour must not survive
  data.set([0, 0, 255, 255], 4);
  const r = resample({ width: 2, height: 1, data }, 4, 1);
  for (let x = 0; x < 4; x++) {
    const o = x * 4;
    if (r.data[o + 3] > 0) assert.ok(r.data[o] < 40, "the transparent red bled into the blue");
  }
});

test("localMax IS SEPARABLE AND CORRECT", () => {
  const src = Float32Array.from([0, 0, 0, 0, 9, 0, 0, 0, 0]);
  const m = localMax(src, 3, 3, 1);
  assert.equal(m[0], 9);
  assert.equal(m[4], 9);
});

test("THE SLOT CANVAS IS THE TILE'S, and the whole face is scaled onto it — never trimmed to ink", () => {
  const png = faceFromCrop(encodePng(crop(87, 104, { hole: true })));
  assert.equal(png.width, CANVAS_W);
  assert.equal(png.height, CANVAS_H);
  const bbox = auditImage(png).inkBbox;
  const [w] = bbox.split("x").map(Number);
  assert.ok(
    w < CANVAS_W && w > CANVAS_W * 0.5,
    `the glyph keeps its own inset extent, got ${bbox}`,
  );
});

test("THE CLI REFUSES A MISSING ARGUMENT AND AN UNDRAWABLE RUNG", async () => {
  assert.throws(() => parseArgs(["--faces", "a", "--identity", "b"]), /--out is required/);
  assert.throws(
    () => parseArgs(["--faces", "a", "--identity", "b", "--out", "c", "--canvas", "big"]),
    /wants WxH/,
  );
  const dir = makeTempDir("face-key-");
  writeFileSync(join(dir, "face_00.png"), encodePng(crop(40, 48)));
  const idp = join(dir, "identity.json");
  writeFileSync(idp, JSON.stringify({ faces: [{ index: 0, rung: "asset-bank" }] }));
  await assert.rejects(
    () => run(["--faces", dir, "--identity", idp, "--out", join(dir, "out")], () => {}),
    /only extract\|procedural/,
  );
  writeFileSync(idp, JSON.stringify({ faces: [{ index: 0, rung: "extract" }] }));
  await assert.rejects(
    () => run(["--faces", dir, "--identity", idp, "--out", join(dir, "out")], () => {}),
    /no representative/,
  );
});

test("THE CLI WRITES ONE FILE PER SLOT, extracted and drawn alike", async () => {
  const dir = makeTempDir("face-key-run-");
  writeFileSync(join(dir, "face_03.png"), encodePng(crop(60, 72)));
  const idp = join(dir, "identity.json");
  writeFileSync(
    idp,
    JSON.stringify({
      faces: [
        { index: 0, rung: "extract", rep: 3 },
        { index: 1, rung: "procedural", glyphSpec: { kind: "dots", n: 5 } },
      ],
    }),
  );
  const out = join(dir, "out");
  const rows = await run(["--faces", dir, "--identity", idp, "--out", out], () => {});
  assert.deepEqual(readdirSync(out).sort(), ["tile-face-symbol_00.png", "tile-face-symbol_01.png"]);
  assert.deepEqual(
    rows.map((r) => r.rung),
    ["extract", "procedural"],
  );
});
