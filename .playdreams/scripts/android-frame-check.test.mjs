import assert from "node:assert/strict";
import { test } from "node:test";
import zlib from "node:zlib";
import { analyzeFrame, captureFrame, decodePng } from "./android-frame-check.mjs";

// ── PNG fixture builder ───────────────────────────────────────────────────────
// Emit a valid 8-bit RGB (colorType 2) PNG. decodePng SKIPS CRCs (screencap output is trusted), so a
// zero CRC is fine — only the signature/IHDR/IDAT(zlib)/IEND structure must be correct.
function makePng(w, h, px) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = 2; // colorType = RGB
  const raw = Buffer.alloc(h * (1 + w * 3));
  let o = 0;
  for (let y = 0; y < h; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < w; x++) {
      const [r, g, b] = px(x, y);
      raw[o++] = r & 0xff;
      raw[o++] = g & 0xff;
      raw[o++] = b & 0xff;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    return Buffer.concat([len, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// A busy, high-contrast, many-colored pattern: alternating 4-px blocks (frequent sharp edges) with
// widely-varying per-pixel colors (many distinct quantized colors) — real "game content".
const contentPx = (x, y) => {
  const block = ((x >> 2) + (y >> 2)) % 2 === 0;
  return block
    ? [(x * 29) & 255, (y * 43) & 255, ((x + y) * 57) & 255]
    : [255 - ((x * 13) & 255), 20, (y * 61) & 255];
};

// ── decode round-trips ─────────────────────────────────────────────────────────

test("decodePng round-trips a known RGB frame (dimensions + pixels)", () => {
  const png = makePng(8, 4, (x, y) => [x * 10, y * 20, 5]);
  const dec = decodePng(png);
  assert.equal(dec.width, 8);
  assert.equal(dec.height, 4);
  assert.equal(dec.channels, 3);
  // pixel (3,2) → r=30 g=40 b=5
  const i = (2 * 8 + 3) * 3;
  assert.deepEqual([dec.data[i], dec.data[i + 1], dec.data[i + 2]], [30, 40, 5]);
});

test("decodePng throws loudly on non-PNG bytes", () => {
  assert.throws(() => decodePng(Buffer.from("not a png at all")), /not a PNG/);
});

// ── the discriminator: blank FAILS, real content PASSES ─────────────────────────

test("a solid-fill frame is BLANK (isBlank true) — the false-pass a live surface hides", () => {
  const solid = analyzeFrame(decodePng(makePng(64, 64, () => [30, 30, 30])));
  assert.equal(solid.isBlank, true);
  assert.ok(solid.uniqueColors <= 2, `solid fill has ~1 color, got ${solid.uniqueColors}`);
  assert.equal(solid.edgeDensity, 0, "a solid fill has zero edges");
});

test("a multi-color, edged frame is CONTENT (isBlank false)", () => {
  const content = analyzeFrame(decodePng(makePng(64, 64, contentPx)));
  assert.equal(content.isBlank, false, JSON.stringify(content));
  assert.ok(content.uniqueColors >= 48, `content has many colors, got ${content.uniqueColors}`);
  assert.ok(content.edgeDensity >= 0.015, `content has edges, got ${content.edgeDensity}`);
});

test("stddev is NOT the discriminator: a smooth gradient has HIGH stddev yet reads BLANK", () => {
  // Horizontal gray gradient: luma varies edge-to-edge (high stddev) but few quantized colors and no
  // sharp (>24) adjacent steps — exactly the trap that would false-pass on stddev alone.
  const grad = analyzeFrame(decodePng(makePng(64, 64, (x) => [x * 4, x * 4, x * 4])));
  assert.ok(grad.stddev > 40, `gradient inflates stddev, got ${grad.stddev}`);
  assert.equal(grad.isBlank, true, "yet distinct-colors + edge-density correctly call it blank");
});

test("per-project thresholds can loosen the blank call (B3 override)", () => {
  const frame = decodePng(makePng(64, 64, (x) => [x * 4, x * 4, x * 4]));
  // With default thresholds → blank; with permissive thresholds → content.
  assert.equal(analyzeFrame(frame).isBlank, true);
  assert.equal(analyzeFrame(frame, { minColors: 4, minEdgeDensity: 0 }).isBlank, false);
});

// ── capture helper (stubbed adb; no real device) ────────────────────────────────

test("captureFrame returns the buffer on a good screencap, error on a truncated one", () => {
  const png = makePng(32, 32, contentPx);
  const okRun = () => ({ code: 0, stdout: png });
  const ok = captureFrame("adb", "serial-1", { runImpl: okRun });
  assert.equal(ok.ok, true);
  assert.ok(Buffer.isBuffer(ok.buffer));

  const tiny = captureFrame("adb", "serial-1", {
    runImpl: () => ({ code: 0, stdout: Buffer.alloc(10) }),
  });
  assert.equal(tiny.ok, false);
  assert.match(tiny.error, /screencap failed/);

  const failed = captureFrame("adb", "serial-1", { runImpl: () => ({ code: 1, stdout: null }) });
  assert.equal(failed.ok, false);
});
