import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectContainer,
  GLOBAL_BAND,
  inkBoxWithin,
  makeInk,
  ratioVerdict,
} from "./reference-content-ratio.mjs";

// A 70x70 warm "disc" on a dark backdrop, with a warm-YELLOW glyph of a chosen size drawn
// on it — the exact geometry of the defect. The disc is the container and is DETECTED here,
// never declared: nothing in roles.json states where it is or how big it is.
const DISC = 70;
const W = 120;
const H = 120;
const DISC_X = 25;
const DISC_Y = 25;

function frame(glyphW, glyphH) {
  const data = new Uint8ClampedArray(W * H * 4);
  const px = (x, y, [r, g, b]) => {
    const i = (y * W + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  };
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) px(x, y, [30, 40, 30]);
  for (let y = DISC_Y; y < DISC_Y + DISC; y += 1)
    for (let x = DISC_X; x < DISC_X + DISC; x += 1) px(x, y, [200, 170, 140]); // warm desaturated tan
  const gx = DISC_X + Math.round((DISC - glyphW) / 2);
  const gy = DISC_Y + Math.round((DISC - glyphH) / 2);
  for (let y = gy; y < gy + glyphH; y += 1)
    for (let x = gx; x < gx + glyphW; x += 1) px(x, y, [250, 210, 60]); // warm yellow
  return { width: W, height: H, data };
}

// The container mask selects anything warm (disc face AND glyph — the disc's full extent).
const CONTAINER = { lumaMin: 120, rMin: 140, gMin: 100 };
// The ink mask separates the glyph from the face it sits on BY HUE, which is the
// discriminator the original measurement lacked.
const GLYPH = { lumaMin: 160, rMin: 150, gMin: 110, bMax: 190, gMinusB: 45 };
const NAIVE = { lumaMin: 160, rMin: 150, gMin: 110 };

const roles = (over = {}) => ({
  roles: [
    {
      id: "powerup-shuffle",
      search: { x: 0, y: 0, w: W, h: H },
      containerMask: CONTAINER,
      ink: GLYPH,
      ...over,
    },
  ],
});

test("the container is DETECTED from the capture, not taken from the role", () => {
  const c = detectContainer(frame(38, 38), roles().roles[0]);
  assert.equal(c.w, DISC);
  assert.equal(c.h, DISC);
  assert.equal(c.x, DISC_X);
});

// ── the motivating defect, on the axis it actually failed ───────────────────
test("FIRES: the original defect was ~1.5x in HEIGHT — width-only would have missed it", () => {
  // Width 0.54 sits comfortably mid-band; height 0.90 does not. A width-only ratio passes
  // this frame, which is exactly why the first version could not see the defect it was
  // built for.
  const v = ratioVerdict(frame(38, 63), roles());
  const r = v.results[0];
  assert.ok(
    r.width >= GLOBAL_BAND.min && r.width <= GLOBAL_BAND.max,
    `width ${r.width} is in band`,
  );
  assert.equal(v.ok, false);
  assert.equal(r.status, "FAIL");
  assert.match(v.problems.join("\n"), /content\/container height = 0\.9, outside 0\.46-0\.69/);
  assert.match(v.problems.join("\n"), /spilled over the rim/);
  assert.equal(v.problems.length, 1, "width is fine, so only height is reported");
});

test("FIRES: oversized on WIDTH is caught on the same terms", () => {
  const v = ratioVerdict(frame(51, 38), roles());
  assert.equal(v.ok, false);
  assert.match(v.problems.join("\n"), /content\/container width = 0\.7286, outside 0\.46-0\.69/);
  assert.match(v.problems.join("\n"), /too LARGE for its container on width/);
});

test("FIRES: oversized on BOTH axes reports both", () => {
  const v = ratioVerdict(frame(51, 63), roles());
  assert.equal(v.problems.length, 2);
  assert.match(v.problems.join("\n"), /width = /);
  assert.match(v.problems.join("\n"), /height = /);
});

test("PASSES: correctly sized on both axes", () => {
  const v = ratioVerdict(frame(38, 38), roles());
  assert.deepEqual(v.problems, []);
  assert.equal(v.results[0].status, "PASS");
  assert.equal(v.results[0].width, 0.5429);
  assert.equal(v.results[0].height, 0.5429);
});

test("FIRES: content too SMALL is caught too", () => {
  const v = ratioVerdict(frame(20, 20), roles());
  assert.equal(v.ok, false);
  assert.match(v.problems.join("\n"), /too SMALL for its container/);
});

// The instrument itself: the mask that produced the original wrong number.
test("the naive bright-and-warm mask returns the CONTAINER, which is how 0.729 was recorded", () => {
  const naive = ratioVerdict(frame(38, 38), roles({ ink: NAIVE }));
  assert.equal(naive.results[0].width, 1, "the mask swallows the whole disc face");
  assert.equal(ratioVerdict(frame(38, 38), roles()).results[0].width, 0.5429);
});

// C3 — enumerate before testing.
test("FIRES: an empty role list is a failure, not a clean run", () => {
  const v = ratioVerdict(frame(38, 38), { roles: [] });
  assert.equal(v.ok, false);
  assert.match(v.problems[0], /passes by measuring nothing/);
  assert.deepEqual(v.results, []);
  assert.equal(ratioVerdict(frame(38, 38), null).ok, false);
});

test("FIRES: an undetectable container is NOT MEASURED, never passing", () => {
  const v = ratioVerdict(
    frame(38, 38),
    roles({ containerMask: { lumaMin: 254, rMin: 254, gMin: 254 } }),
  );
  assert.equal(v.ok, false);
  assert.equal(v.results[0].status, "NOT MEASURED");
  assert.match(v.problems[0], /the container could not be detected/);
});

test("FIRES: a role with no containerMask is refused — a declared box is the defect", () => {
  const v = ratioVerdict(frame(38, 38), roles({ containerMask: undefined }));
  assert.match(
    v.problems[0],
    /the denominator must be DETECTED in this capture, not declared as a rectangle/,
  );
});

test("FIRES: a per-role band with no cited measurement is refused", () => {
  const v = ratioVerdict(frame(51, 38), roles({ band: { min: 0.7, max: 0.75 } }));
  assert.equal(v.ok, false);
  assert.match(v.problems[0], /without a citedMeasurement/);
});

test("PASSES: a per-role band WITH a citation is honoured on both axes", () => {
  const v = ratioVerdict(
    frame(51, 51),
    roles({
      band: { min: 0.7, max: 0.75 },
      citedMeasurement: "M-031: shuffle disc re-measured at 1080p",
    }),
  );
  assert.equal(v.ok, true);
  assert.match(v.results[0].bandSource, /per-role \(M-031/);
});

test("FIRES: a role with no id, no ink mask, or a duplicate id", () => {
  assert.match(
    ratioVerdict(frame(38, 38), roles({ ink: undefined })).problems[0],
    /no ink mask spec/,
  );
  assert.match(
    ratioVerdict(frame(38, 38), { roles: [{ containerMask: CONTAINER, ink: GLYPH }] }).problems[0],
    /no id/,
  );
  const r = roles().roles[0];
  assert.match(
    ratioVerdict(frame(38, 38), { roles: [r, r] }).problems.join(""),
    /duplicate role id/,
  );
});

test("inkBoxWithin stays inside the box it is given", () => {
  const p = frame(38, 38);
  const box = inkBoxWithin(p, { x: DISC_X, y: DISC_Y, w: DISC, h: DISC }, makeInk(GLYPH));
  assert.equal(box.w, 38);
  assert.ok(box.x >= DISC_X && box.x + box.w <= DISC_X + DISC);
  assert.equal(inkBoxWithin(p, { x: 0, y: 0, w: 5, h: 5 }, makeInk(GLYPH)), null);
});
