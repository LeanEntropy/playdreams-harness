import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { compareValueMaps, decodeImage, valueMap } from "./jen-value-map.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "jen-value-map.mjs");

// A dark WxH image with one bright square centred on (cx, cy) in 0..1 coordinates.
function spot(w, h, cx, cy, size = 8, bg = 20) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const lit = Math.abs(x + 0.5 - cx * w) <= size / 2 && Math.abs(y + 0.5 - cy * h) <= size / 2;
      const v = lit ? 255 : bg;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  return { width: w, height: h, data };
}

test("identical images: zero grid delta, zero hotspot offset", () => {
  const a = spot(64, 64, 0.25, 0.25);
  const r = compareValueMaps(valueMap(a), valueMap(a));
  assert.equal(r.gridDelta, 0);
  assert.equal(r.hotspotDistance, 0);
});

test("moved spot: hotspot offset is measured in normalized coordinates", () => {
  const r = compareValueMaps(
    valueMap(spot(64, 64, 0.25, 0.25)),
    valueMap(spot(64, 64, 0.75, 0.25)),
  );
  assert.ok(Math.abs(r.hotspotOffset.dx - 0.5) < 0.05, `dx ${r.hotspotOffset.dx}`);
  assert.ok(Math.abs(r.hotspotOffset.dy) < 0.05, `dy ${r.hotspotOffset.dy}`);
  assert.ok(r.gridDelta > 0);
});

test("grid delta grows with the global value shift and ignores image size", () => {
  const ref = valueMap(spot(64, 64, 0.5, 0.5, 8, 20));
  const same = valueMap(spot(128, 128, 0.5, 0.5, 16, 20));
  const lighter = valueMap(spot(64, 64, 0.5, 0.5, 8, 120));
  const near = compareValueMaps(ref, same).gridDelta;
  const far = compareValueMaps(ref, lighter).gridDelta;
  assert.ok(near < 0.02, `near ${near}`);
  assert.ok(far > 0.3, `far ${far}`);
  assert.ok(Math.abs(compareValueMaps(ref, same).hotspotDistance) < 0.05);
});

test("CLI reads two PNGs and prints both numbers as JSON", () => {
  const dir = makeTempDir("jen-value-map-");
  try {
    const a = join(dir, "ref.png");
    const b = join(dir, "cand.png");
    writeFileSync(a, encodePng(spot(64, 64, 0.25, 0.75)));
    writeFileSync(b, encodePng(spot(64, 64, 0.25, 0.25)));
    const out = JSON.parse(
      execFileSync(process.execPath, [CLI, a, b, "--json"], {
        windowsHide: true,
        encoding: "utf8",
      }),
    );
    assert.ok(Math.abs(out.hotspotOffset.dy + 0.5) < 0.05);
    assert.equal(typeof out.gridDelta, "number");
    const text = execFileSync(process.execPath, [CLI, a, b], {
      windowsHide: true,
      encoding: "utf8",
    });
    assert.match(text, /grid delta/i);
    assert.match(text, /hotspot/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI refuses a missing input", () => {
  assert.throws(() =>
    execFileSync(process.execPath, [CLI, "nope.png", "nope2.png"], {
      windowsHide: true,
      stdio: "pipe",
    }),
  );
});

// A26: a 16x16 JPEG (ffmpeg -q:v 2), white top-left quadrant on black.
const JPEG_16 =
  "/9j//gAQTGF2YzYyLjI4LjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAQAAAAAAAAAAAAAAAAAABwgBAQAAAAAAAAAAAAAAAAAAAAAQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAQABADARIAAhIAAxIA/9oADAMBAAIRAxEAPwC/sAAAAD//2Q==";

test("A26: JPEG without ffmpeg refuses with a remedy, never 'bad signature'", () => {
  const preflight = { ok: false, reason: "ffmpeg not found", hint: "install ffmpeg: X" };
  assert.throws(
    () => decodeImage(Buffer.from(JPEG_16, "base64"), "bg.jpg", { preflight }),
    /JPEG.*ffmpeg not found.*install ffmpeg: X.*convert it to PNG/s,
  );
});

test("A26: JPEG is decoded through ffmpeg when present (injected run)", () => {
  const png = encodePng(spot(16, 16, 0.25, 0.25, 8, 0));
  let seen = null;
  const run = (bin, args) => {
    seen = { bin, args };
    return png;
  };
  const img = decodeImage(Buffer.from(JPEG_16, "base64"), "bg.jpg", {
    preflight: { ok: true, bin: "ffmpeg" },
    run,
  });
  assert.equal(img.width, 16);
  assert.equal(seen.bin, "ffmpeg");
  assert.ok(seen.args.includes("bg.jpg"));
});

test("A26: CLI compares a real JPEG against a PNG (skips without ffmpeg)", (t) => {
  if (!ffmpegPreflight().ok) return t.skip("ffmpeg not installed");
  const dir = makeTempDir("jen-value-map-jpeg-");
  try {
    const a = join(dir, "ref.jpg");
    const b = join(dir, "cand.png");
    writeFileSync(a, Buffer.from(JPEG_16, "base64"));
    writeFileSync(b, encodePng(spot(16, 16, 0.25, 0.25, 8, 0)));
    const out = JSON.parse(
      execFileSync(process.execPath, [CLI, a, b, "--json"], {
        windowsHide: true,
        encoding: "utf8",
      }),
    );
    assert.ok(out.gridDelta < 0.05, `gridDelta ${out.gridDelta}`);
    assert.ok(out.refHotspot.x < 0.5 && out.refHotspot.y < 0.5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
