import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildConfig, flatKeyColorFor } from "./jen-config.mjs";
import {
  cropAlphaMargins,
  defringeFile,
  hexToRgb,
  keyOut,
  removeBackground,
  resolveKeyColor,
} from "./jen-remove-bg.mjs";
import { keySpill, MAGENTA } from "./lib/defringe.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

test("hexToRgb parses magenta", () => {
  assert.deepEqual(hexToRgb("#FF00FF"), { r: 255, g: 0, b: 255 });
});

test("keyOut zeroes alpha on near-key pixels only", () => {
  const buf = Buffer.from([255, 0, 255, 255, 255, 255, 255, 255]);
  const out = keyOut(buf, 2, 1, { r: 255, g: 0, b: 255 }, 40);
  assert.equal(out[3], 0);
  assert.equal(out[7], 255);
});

test("resolveKeyColor resolves the SAME configured color the generator paints (prompt<->keyer)", () => {
  // The blocker this fixes: the generator injected flatKeyColorFor(family, cfg) while the remover
  // defaulted to the bare constant, so JEN_FLATKEY_COLOR=#00FF00 painted green and stripped magenta.
  // Pin both to one source: whatever the generator asks for, the keyer must strip.
  const cfg = buildConfig({ JEN_FLATKEY_COLOR: "#00FF00" });
  for (const family of ["nano-banana", "flux", "gpt-image-2", undefined]) {
    const painted = flatKeyColorFor(family, cfg);
    assert.equal(resolveKeyColor(undefined, { family, cfg }), painted, `${family} must agree`);
    assert.equal(painted, "#00FF00");
  }
  // An explicit color still wins (the CLI's positional hex argument).
  assert.equal(resolveKeyColor("#123456", { family: "flux", cfg }), "#123456");
});

test("cropAlphaMargins trims dead transparent margins without touching pixels (Godot crash guard)", () => {
  // 8x8 fully transparent except one opaque pixel at (3,4): 100% margin is exactly the shape that
  // crashed Godot 4.6's importer, and the native-alpha path has no keying pass to crop it.
  const w = 8,
    h = 8;
  const data = Buffer.alloc(w * h * 4, 0);
  const i = (4 * w + 3) * 4;
  data[i] = 200;
  data[i + 1] = 100;
  data[i + 2] = 50;
  data[i + 3] = 255;
  const out = cropAlphaMargins({ data, width: w, height: h }, 1); // pad 1
  assert.equal(out.cropped, true);
  assert.equal(out.width, 3); // 1px subject + 1px pad each side
  assert.equal(out.height, 3);
  const c = (1 * out.width + 1) * 4;
  assert.deepEqual(
    [out.data[c], out.data[c + 1], out.data[c + 2], out.data[c + 3]],
    [200, 100, 50, 255],
  );
});

test("removeBackground finishes the cut with the shared defringe — a pink border edge comes out clean", async () => {
  // A subject cropped by the canvas on its left: a blue body with a 2-column magenta-cast fringe the
  // keyer's tolerance lets through, and a pure-magenta ground on the right that the key removes.
  const w = 12;
  const h = 8;
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      data.set(
        x < 2 ? [230, 70, 210, 255] : x < 8 ? [40, 90, 200, 255] : [255, 0, 255, 255],
        (y * w + x) * 4,
      );
  const dir = makeTempDir("rmbg-defringe-");
  try {
    const inPath = join(dir, "in.png");
    writeFileSync(inPath, encodePng({ width: w, height: h, data }));
    const read = async (opts) => {
      const outPath = join(dir, "out.png");
      await removeBackground(inPath, outPath, { keyColor: "#FF00FF", crop: false, ...opts });
      return decodePng(readFileSync(outPath)).data;
    };
    const finished = await read({});
    const [r, g, b] = finished.subarray(0, 3);
    assert.ok(keySpill(r, g, b, MAGENTA) <= 0, `the border fringe is despilled: ${[r, g, b]}`);
    assert.equal(finished[(0 * w + 9) * 4 + 3], 0, "the ground is still keyed out");
    assert.deepEqual([...finished.subarray(16, 20)], [40, 90, 200, 255], "the body is untouched");
    const raw = await read({ defringe: false });
    assert.deepEqual(
      [...raw.subarray(0, 4)],
      [230, 70, 210, 255],
      "defringe:false skips the finish",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("defringeFile finishes a learned-matte cutout: its black soft rim takes the art's colour", async () => {
  // What a learned matte (rembg isnet-anime) hands back: an orange body already on transparency,
  // ringed by a 1 px near-black rim at partial alpha. Nothing to key — only the finish runs.
  const w = 10;
  const h = 10;
  const data = Buffer.alloc(w * h * 4);
  for (let y = 1; y < 9; y++)
    for (let x = 1; x < 9; x++) {
      const rim = x === 1 || x === 8 || y === 1 || y === 8;
      data.set(rim ? [12, 10, 9, 120] : [230, 140, 40, 255], (y * w + x) * 4);
    }
  const dir = makeTempDir("rmbg-matte-");
  try {
    const inPath = join(dir, "in.png");
    const outPath = join(dir, "out.png");
    writeFileSync(inPath, encodePng({ width: w, height: h, data }));
    await defringeFile(inPath, outPath, { keyColor: "#FF00FF" });
    const out = decodePng(readFileSync(outPath));
    assert.equal(out.width, w, "the finish never crops");
    const rim = [...out.data.subarray((1 * w + 4) * 4, (1 * w + 4) * 4 + 4)];
    assert.equal(rim[3], 120, "the rim keeps its soft alpha");
    assert.ok(rim[0] > 150 && rim[1] > 80, `the rim took the body's orange: ${rim}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cropAlphaMargins is a no-op when there is no margin, and safe on a fully transparent image", () => {
  const full = Buffer.alloc(2 * 2 * 4, 255);
  const none = cropAlphaMargins({ data: full, width: 2, height: 2 });
  assert.equal(none.cropped, false);
  assert.equal(none.width, 2);
  const empty = cropAlphaMargins({ data: Buffer.alloc(2 * 2 * 4, 0), width: 2, height: 2 });
  assert.equal(empty.cropped, false); // nothing to crop to — return the image untouched
});

test("a key colour may be written #F0F, and one that is no colour is refused", () => {
  assert.deepEqual(hexToRgb("#F0F"), { r: 255, g: 0, b: 255 });
  assert.deepEqual(hexToRgb("0f8"), { r: 0, g: 255, b: 136 });
  for (const bad of ["#FF00F", "magenta", "", "#GG00FF"])
    assert.throws(() => hexToRgb(bad), /not a colour/, bad);
});
