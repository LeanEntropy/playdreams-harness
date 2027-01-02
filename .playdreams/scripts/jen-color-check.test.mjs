import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { colorCheck, colorCheckFiles, detectBars } from "./jen-color-check.mjs";
import { compositeFiles } from "./jen-composite.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "jen-color-check.mjs");

// Paint WxH from fn(u, v) -> [r,g,b] over normalized coordinates.
function paint(w, h, fn) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn((x + 0.5) / w, (y + 0.5) / h);
      data.set([r, g, b, 255], (y * w + x) * 4);
    }
  return { width: w, height: h, data };
}
// A "scene": sky blue on top, grass green below, a warm band; colour varies with position.
const scene = (u, v) =>
  v < 0.4 ? [70, 130 + 60 * u, 230] : v < 0.55 ? [220, 150, 60] : [60 + 40 * u, 170, 50];
const grey = (k) => (u, v) => {
  const [r, g, b] = scene(u, v);
  const m = (r + g + b) / 3;
  return [r, g, b].map((c) => Math.round(c * (1 - k) + m * k));
};
// Pad an image with uniform bars: top/bottom (letterbox) or left/right (pillarbox).
function pad(img, bar, horizontal, rgb = [0, 0, 0]) {
  const w = img.width + (horizontal ? 0 : 2 * bar);
  const h = img.height + (horizontal ? 2 * bar : 0);
  const out = paint(w, h, () => rgb);
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const s = (y * img.width + x) * 4;
      const d = ((y + (horizontal ? bar : 0)) * w + x + (horizontal ? 0 : bar)) * 4;
      out.data.set(img.data.subarray(s, s + 4), d);
    }
  return out;
}

test("same scene at two resolutions, same aspect: near-zero deltas, no flags", () => {
  const r = colorCheck(paint(320, 180, scene), paint(160, 90, scene));
  assert.equal(r.verdict, "measured");
  assert.equal(r.status, "pass");
  assert.ok(Math.abs(r.saturation.meanDelta) < 0.01, JSON.stringify(r.saturation));
  assert.ok(Math.abs(r.brightness.meanDelta) < 0.01, JSON.stringify(r.brightness));
  assert.deepEqual(r.flags, []);
  assert.equal(r.cells.length, 16);
});

test("same colour, different crops of the same aspect: near-zero deltas", () => {
  const flat = (u) => [200, 60 + 10 * u, 40];
  const a = paint(200, 100, flat);
  const b = paint(120, 60, (u) => flat(0.3 + 0.4 * u)); // a tighter crop of the same surface
  const r = colorCheck(a, b);
  assert.equal(r.verdict, "measured");
  assert.ok(Math.abs(r.saturation.meanDelta) < 0.02);
  assert.ok(Math.abs(r.brightness.worstCell.delta) < 0.02);
  assert.deepEqual(r.flags, []);
});

test("a clearly desaturated render is flagged greyer", () => {
  const r = colorCheck(paint(160, 90, scene), paint(160, 90, grey(0.7)));
  assert.equal(r.verdict, "measured");
  assert.ok(r.saturation.meanDelta < -0.2, `mean ${r.saturation.meanDelta}`);
  assert.ok(
    r.flags.some((f) => /greyer/.test(f)),
    r.flags.join("; "),
  );
});

test("aspect mismatch without a regions map is unavailable, never a number", () => {
  const r = colorCheck(paint(160, 90, scene), paint(120, 120, scene));
  assert.equal(r.verdict, "unavailable");
  assert.equal(r.status, "unverifiable");
  assert.match(r.reason, /aspect/);
  assert.equal(r.saturation, undefined);
});

test("letterboxed and pillarboxed inputs are refused; a one-sided flat sky is not a letterbox", () => {
  const ref = paint(160, 90, scene);
  const boxed = pad(paint(160, 70, scene), 10, true); // 160x90, black bars top and bottom
  assert.ok(detectBars(boxed).top > 0 && detectBars(boxed).bottom > 0);
  const r = colorCheck(ref, boxed);
  assert.equal(r.verdict, "unavailable");
  assert.match(r.reason, /letterbox/);
  const pillar = pad(paint(120, 90, scene), 20, false);
  assert.equal(colorCheck(pillar, ref).verdict, "unavailable");
  const skyOnly = paint(160, 90, (u, v) => (v < 0.3 ? [90, 150, 230] : scene(u, v)));
  assert.deepEqual(detectBars(skyOnly), { top: 0, bottom: 0, left: 0, right: 0 });
});

test("regions map: measures mapped boxes, refuses a box that overlaps a bar", () => {
  const ref = paint(160, 90, scene);
  const boxed = pad(paint(160, 70, scene), 10, true);
  // The picture inside the letterbox spans y 10/90..80/90; sky is its top 40%.
  const sky = {
    name: "sky",
    ref: { x: 0, y: 0, w: 1, h: 0.4 },
    render: { x: 0, y: 0.12, w: 1, h: 0.3 },
  };
  const ok = colorCheck(ref, boxed, { regions: [sky] });
  assert.equal(ok.verdict, "measured");
  assert.equal(ok.mode, "regions");
  assert.equal(ok.saturation.worstCell.name, "sky");
  assert.ok(Math.abs(ok.saturation.meanDelta) < 0.03);
  const bad = colorCheck(ref, boxed, {
    regions: [
      { name: "edge", ref: { x: 0, y: 0, w: 1, h: 0.5 }, render: { x: 0, y: 0, w: 1, h: 0.5 } },
    ],
  });
  assert.equal(bad.verdict, "unavailable");
  assert.match(bad.reason, /overlaps/);
});

test("missing reference: unavailable with status absent; CLI exits 3", () => {
  const dir = makeTempDir("jen-color-check-");
  const render = join(dir, "render.png");
  writeFileSync(render, encodePng(paint(64, 36, scene)));
  const r = colorCheckFiles(join(dir, "nope.png"), render);
  assert.equal(r.verdict, "unavailable");
  assert.equal(r.status, "absent");
  let code = 0;
  try {
    execFileSync(process.execPath, [CLI, join(dir, "nope.png"), render, "--json"], {
      windowsHide: true,
      encoding: "utf8",
      env: spawnEnvForTests(),
      stdio: "pipe",
    });
  } catch (e) {
    code = e.status;
    assert.equal(JSON.parse(e.stdout).verdict, "unavailable");
  }
  assert.equal(code, 3);
});

test("CLI measures two PNGs (exit 0) and refuses a composite (exit 2)", () => {
  const dir = makeTempDir("jen-color-check-");
  const a = join(dir, "ref.png");
  const b = join(dir, "render.png");
  writeFileSync(a, encodePng(paint(160, 90, scene)));
  writeFileSync(b, encodePng(paint(160, 90, grey(0.7))));
  const run = (...args) =>
    execFileSync(process.execPath, [CLI, ...args], {
      windowsHide: true,
      encoding: "utf8",
      env: spawnEnvForTests(),
      stdio: "pipe",
    });
  const out = JSON.parse(run(a, b, "--json"));
  assert.equal(out.verdict, "measured");
  assert.ok(out.flags.length > 0);
  assert.match(run(a, b), /saturation\s+mean delta -/);
  const comp = join(dir, "compare.png");
  assert.equal(compositeFiles([a, b], { out: comp, height: 64 }).status, "pass");
  let code = 0;
  try {
    run(comp, comp);
  } catch (e) {
    code = e.status;
    assert.match(e.stderr, /composite/);
  }
  assert.equal(code, 2);
});
