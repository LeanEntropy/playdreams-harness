import assert from "node:assert/strict";
import test from "node:test";
import {
  analysisFramesArgs,
  cfrArgs,
  clampToFrame,
  evenSample,
  frameMask,
  runFfmpeg,
  screenComponents,
  validateReferenceLayout,
} from "./footage-reference-layout.mjs";
import { countSlots, innerBox } from "./footage-slots.mjs";

const CFG = {
  hpRadius: 4,
  hpTol: 16,
  closeRx: 2,
  closeRy: 1,
  minAreaFrac: 0.0008,
  rootValleyFrac: 0.02,
  valleyFrac: 0.2,
  maxDensity: 0.9,
  minRunFrac: 0.004,
  minSizeFrac: 0.012,
  edgeMarginFrac: 0.04,
  maxDepth: 5,
  preferAxis: "y",
};

function frame(width, height, at) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = at(x, y);
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  return { width, height, data };
}

test("the ffmpeg argv builders normalise to CFR and scale the analysis frames", () => {
  assert.deepEqual(cfrArgs({ video: "in.mp4", out: "cfr.mp4", fps: 24 }), [
    "-y",
    "-i",
    "in.mp4",
    "-vf",
    "fps=24",
    "-fps_mode",
    "cfr",
    "-an",
    "cfr.mp4",
  ]);
  const a = analysisFramesArgs({ video: "cfr.mp4", fps: 5, width: 240, outDir: "d" });
  assert.ok(a.includes("fps=5,scale=240:-2"), "sampled AND scaled in one filter chain");
  assert.ok(a.at(-1).endsWith("a_%05d.png"));
});

test("runFfmpeg concatenates BOTH streams — the banner is on stderr and exit codes vary", () => {
  const out = runFfmpeg(process.execPath, [
    "-e",
    "console.log('OUT');console.error('ERR');process.exit(1)",
  ]);
  assert.match(out, /OUT/);
  assert.match(out, /ERR/, "a nonzero exit must not lose the output");
});

test("evenSample spans the range and never invents entries", () => {
  assert.deepEqual(evenSample([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 3), [0, 5, 9]);
  assert.deepEqual(
    evenSample([1, 2], 5),
    [1, 2],
    "asking for more than exists returns what exists",
  );
});

test("clampToFrame keeps a rounded-up crop inside the source", () => {
  assert.deepEqual(clampToFrame({ x: 0, y: 0, w: 578, h: 1282 }, { width: 576, height: 1280 }), {
    x: 0,
    y: 0,
    w: 576,
    h: 1280,
  });
});

test("innerBox insets past a panel's own border", () => {
  assert.deepEqual(innerBox({ x: 10, y: 20, w: 100, h: 40 }), { x: 12, y: 22, w: 96, h: 36 });
});

test("screenComponents decomposes a synthetic HUD into its bands and cells", () => {
  // A portrait screen: two corner buttons flanking a centred readout, a hollow panel
  // below them, a tiled board, and a bottom button row — all over a smooth gradient,
  // which the decomposition must ignore entirely.
  const W = 120;
  const H = 280;
  const topRow = (x, y) =>
    y >= 20 && y < 36 && ((x >= 4 && x < 20) || (x >= 48 && x < 72) || (x >= 100 && x < 116));
  const panel = (x, y) =>
    y >= 50 && y < 78 && x >= 28 && x < 92 && (x < 30 || x >= 90 || y < 52 || y >= 76);
  const board = (x, y) =>
    y >= 100 && y < 220 && x >= 6 && x < 114 && (x - 6) % 12 < 10 && (y - 100) % 12 < 10;
  const bottom = (x, y) => y >= 245 && y < 265 && ((x >= 20 && x < 40) || (x >= 80 && x < 100));
  const lit = (x, y) => topRow(x, y) || panel(x, y) || board(x, y) || bottom(x, y);
  const f = frame(W, H, (x, y) => (lit(x, y) ? 230 : 40 + y * 0.2));
  const boxes = screenComponents(frameMask(f, CFG), W, H, CFG);
  const norm = boxes.map((b) => ({ x: +(b.x / W).toFixed(2), y: +(b.y / H).toFixed(2) }));
  const near = (x, y) => norm.some((b) => Math.abs(b.x - x) < 0.07 && Math.abs(b.y - y) < 0.03);
  assert.ok(boxes.length >= 6, `found ${boxes.length} components: ${JSON.stringify(norm)}`);
  const biggest = boxes[0];
  assert.ok(
    biggest.h / H > 0.35 && biggest.w / W > 0.8,
    "the board is the biggest component and stays whole",
  );
  assert.ok(near(0.03, 0.07), `top-left button: ${JSON.stringify(norm)}`);
  assert.ok(near(0.83, 0.07), `top-right button: ${JSON.stringify(norm)}`);
  assert.ok(near(0.4, 0.07), `the centred readout between them: ${JSON.stringify(norm)}`);
  assert.ok(
    near(0.23, 0.18),
    `the hollow panel below the readout, unsliced: ${JSON.stringify(norm)}`,
  );
  assert.ok(near(0.17, 0.88) && near(0.67, 0.88), `both bottom buttons: ${JSON.stringify(norm)}`);
});

test("countSlots discovers the item width and corroborates the capacity two ways", () => {
  // A 4-slot tray, 100px of interior, items 20px on a 25px pitch. It is seen empty,
  // half full and full, exactly as a real tray is.
  const inner = { x: 0, y: 0, w: 100, h: 20 };
  const withItems = (n) => {
    const p = new Uint32Array(100);
    for (let k = 0; k < n; k++) for (let x = k * 25; x < k * 25 + 20; x++) p[x] = 18;
    return p;
  };
  const profiles = [0, 1, 2, 4, 3, 0].map((n, i) => ({ atS: i, profile: withItems(n) }));
  const r = countSlots({ inner, profiles });
  assert.equal(r.countable, true, "it fills and it empties");
  assert.equal(r.observedMax, 4);
  assert.equal(r.widthCapacity, 4, "100px of interior over a 25px pitch");
  assert.equal(r.agreement, "corroborated");
  assert.equal(r.count, 4);
  assert.equal(r.itemWidthPx, 20);
});

test("countSlots claims NO count when its two readings disagree", () => {
  const inner = { x: 0, y: 0, w: 100, h: 20 };
  const p = new Uint32Array(100);
  for (let x = 0; x < 20; x++) p[x] = 18; // one item, ever, in a box that would fit five
  const r = countSlots({
    inner,
    profiles: [
      { atS: 0, profile: p },
      { atS: 1, profile: new Uint32Array(100) },
    ],
  });
  assert.equal(r.countable, false, "never more than one item is not a countable tray");
  assert.equal(r.count, null);
  assert.match(r.evidence, /DISAGREE/);
});

test("countSlots refuses when no repeating item width exists", () => {
  const inner = { x: 0, y: 0, w: 100, h: 20 };
  // Only particle-sized runs: nothing wide enough to be an item.
  const p = new Uint32Array(100);
  for (const x of [3, 4, 30, 31, 70]) p[x] = 18;
  const r = countSlots({ inner, profiles: [{ atS: 0, profile: p }] });
  assert.equal(r.countable, false);
  assert.match(r.evidence, /no repeating item-width/);
});

test("validateReferenceLayout enforces the output contract", () => {
  const good = {
    screens: [
      {
        id: "screen-01",
        still: { path: "s.png" },
        absences: [{ type: "timer", found: false, evidence: "..." }],
        components: [
          {
            id: "c1",
            box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
            type: "tray-shelf",
            confidence: 0.8,
            evidence: "...",
          },
        ],
      },
    ],
  };
  assert.deepEqual(validateReferenceLayout(good), { ok: true, errors: [] });

  assert.match(validateReferenceLayout({ screens: [] }).errors.join(), /no screens/);
  const bad = structuredClone(good);
  bad.screens[0].components[0].box.w = 1.4;
  assert.match(validateReferenceLayout(bad).errors.join(), /outside the frame/);
  const unevidenced = structuredClone(good);
  unevidenced.screens[0].components[0].evidence = "";
  assert.match(validateReferenceLayout(unevidenced).errors.join(), /with no evidence/);
  const noAbsences = structuredClone(good);
  noAbsences.screens[0].absences = undefined;
  assert.match(
    validateReferenceLayout(noAbsences).errors.join(),
    /absences must be recorded explicitly/,
  );
});
