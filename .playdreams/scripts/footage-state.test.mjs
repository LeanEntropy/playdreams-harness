import assert from "node:assert/strict";
import test from "node:test";
import { descDistance } from "./footage-likeness.mjs";
import {
  boxFill,
  brightRows,
  cellDescriptor,
  chroma,
  contentRuns,
  indexBox,
  itemMask,
  itemThreshold,
  maskColumns,
  modal,
  normToPx,
  otsu,
  packingGeometry,
} from "./footage-state.mjs";

// A synthetic band: dark backdrop, bright near-neutral items on a fixed pitch, with
// an optional coloured burst that is bright but NOT neutral.
function band(width, height, { x0 = 20, pitch = 30, itemW = 24, items = [], burstAt = null } = {}) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 30;
    data[i * 4 + 1] = 60;
    data[i * 4 + 2] = 35;
    data[i * 4 + 3] = 255;
  }
  const put = (x0p, w, rgb) => {
    for (let y = 8; y < height - 8; y++)
      for (let x = x0p; x < x0p + w; x++) {
        if (x < 0 || x >= width) continue;
        const i = (y * width + x) * 4;
        data[i] = rgb[0];
        data[i + 1] = rgb[1];
        data[i + 2] = rgb[2];
      }
  };
  for (const it of items) put(x0 + it.k * pitch, itemW, it.rgb ?? [240, 240, 238]);
  if (burstAt !== null) put(x0 + burstAt * pitch, itemW, [120, 200, 250]);
  return { width, height, data };
}

test("normToPx clamps a normalized box into the frame", () => {
  const b = normToPx({ x: 0.5, y: 0.5, w: 0.9, h: 0.9 }, { width: 100, height: 100 });
  assert.equal(b.x, 50);
  assert.equal(b.w, 50);
  assert.equal(b.h, 50);
});

test("otsu splits two separated populations and reports high separability", () => {
  const vals = [...Array(200).fill(10), ...Array(200).fill(200)];
  const r = otsu(vals);
  assert.ok(r.ok);
  assert.ok(r.threshold > 10 && r.threshold < 200);
  assert.ok(r.separation > 0.9, `separation ${r.separation}`);
});

// Separability is NOT a bimodality test — a single Gaussian scores 0.64 on it. The
// valley depth is what distinguishes one hill from two, and the guards depend on it.
test("otsu's valley depth separates one population from two", () => {
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const bell = (centre, spread, n) =>
    Array.from({ length: n }, () => {
      let a = 0;
      for (let k = 0; k < 6; k++) a += rnd();
      return centre + (a - 3) * spread;
    });
  const single = otsu(bell(100, 12, 2000));
  const double = otsu([...bell(40, 6, 1000), ...bell(200, 6, 1000)]);
  assert.ok(single.separation > 0.5, "a single population still scores high on separability");
  assert.ok(single.valleyDepth < 0.25, `single valley ${single.valleyDepth}`);
  assert.ok(double.valleyDepth > 0.9, `double valley ${double.valleyDepth}`);
});

test("otsu refuses a constant signal instead of inventing a split", () => {
  const r = otsu(Array(50).fill(7));
  assert.equal(r.ok, false);
  assert.equal(r.reason, "constant signal");
});

test("itemThreshold finds the bright minority a single pass misses", () => {
  // A big dark backdrop, a mid-tone panel, and a small bright item population.
  const vals = [...Array(4000).fill(50), ...Array(1500).fill(120), ...Array(300).fill(240)];
  const one = otsu(vals);
  const two = itemThreshold(vals);
  assert.equal(two.stage, 2);
  assert.ok(two.threshold > one.threshold, `${two.threshold} should exceed ${one.threshold}`);
  assert.ok(two.threshold > 120 && two.threshold < 240);
});

test("chroma separates a neutral item face from a coloured burst", () => {
  const neutral = new Uint8Array([240, 238, 236, 255]);
  const coloured = new Uint8Array([120, 200, 250, 255]);
  assert.ok(chroma(neutral, 0) < 10);
  assert.ok(chroma(coloured, 0) > 100);
});

test("itemMask keeps neutral items and drops a bright coloured burst", () => {
  const f = band(200, 40, { items: [{ k: 0 }], burstAt: 2 });
  const m = itemMask(f, { y0: 4, y1: 36, lumaThr: 150, chromaThr: 40 });
  const cols = maskColumns(m, f.width, f.height);
  const runs = contentRuns(cols, { need: 4 });
  assert.equal(runs.length, 1, "only the neutral item should survive");
  assert.ok(runs[0].start >= 18 && runs[0].start <= 22);
});

test("contentRuns bridges an item's own internal dark gap", () => {
  const cols = new Uint32Array(60);
  for (let x = 10; x < 40; x++) cols[x] = 20;
  for (let x = 22; x < 27; x++) cols[x] = 0; // a glyph carved out of the middle
  const runs = contentRuns(cols, { need: 5, minRun: 8, bridge: 6 });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].start, 10);
  assert.equal(runs[0].end, 39);
});

test("contentRuns keeps genuinely separate items apart", () => {
  const cols = new Uint32Array(120);
  for (let x = 10; x < 34; x++) cols[x] = 20;
  for (let x = 44; x < 68; x++) cols[x] = 20;
  const runs = contentRuns(cols, { need: 5, minRun: 8, bridge: 6 });
  assert.equal(runs.length, 2);
});

test("modal reports the most common value and its support", () => {
  const m = modal([5, 5, 5, 7, 9]);
  assert.equal(m.value, 5);
  assert.equal(m.count, 3);
  assert.equal(m.total, 5);
});

test("packingGeometry recovers item width, pitch and origin from runs", () => {
  const frames = [];
  for (let n = 1; n <= 4; n++) {
    const runs = [];
    for (let k = 0; k < n; k++) runs.push({ start: 20 + k * 30, end: 20 + k * 30 + 23 });
    for (let r = 0; r < 4; r++) frames.push(runs);
  }
  const g = packingGeometry(frames);
  assert.ok(g.ok);
  assert.equal(g.itemWidth, 24);
  assert.equal(g.pitch, 30);
  assert.equal(g.x0, 20);
});

test("packingGeometry refuses when there is almost nothing to measure", () => {
  const g = packingGeometry([[{ start: 1, end: 5 }], []]);
  assert.equal(g.ok, false);
  assert.match(g.reason, /only \d+ runs observed/);
});

test("boxFill is high on an occupied slot and near zero on an empty one", () => {
  const f = band(200, 40, { items: [{ k: 0 }] });
  const m = itemMask(f, { y0: 4, y1: 36, lumaThr: 150, chromaThr: 40 });
  const geom = { x0: 20, pitch: 30, itemWidth: 24 };
  const win = { y0: 4, y1: 36 };
  const full = boxFill(m, f.width, f.height, indexBox(0, geom, win, 0.08));
  const empty = boxFill(m, f.width, f.height, indexBox(2, geom, win, 0.08));
  assert.ok(full > 0.5, `full ${full}`);
  assert.ok(empty < 0.05, `empty ${empty}`);
});

test("brightRows finds the rows items occupy", () => {
  const f = band(200, 40, { items: [{ k: 0 }] });
  const rows = brightRows(f, 150);
  assert.equal(rows[0], 0);
  assert.ok(rows[20] > 0);
});

test("cellDescriptor tells two item faces apart and matches a repeat of one", () => {
  const a = band(200, 40, { items: [{ k: 0, rgb: [240, 240, 238] }] });
  const b = band(200, 40, { items: [{ k: 0, rgb: [240, 240, 238] }] });
  const c = band(200, 40, { items: [{ k: 0, rgb: [250, 180, 60] }] });
  const geom = { x0: 20, pitch: 30, itemWidth: 24 };
  const win = { y0: 4, y1: 36 };
  const da = cellDescriptor(a, indexBox(0, geom, win, 0.08));
  const db = cellDescriptor(b, indexBox(0, geom, win, 0.08));
  const dc = cellDescriptor(c, indexBox(0, geom, win, 0.08));
  assert.ok(descDistance(da, db) < 1);
  assert.ok(descDistance(da, dc) > 20);
});
