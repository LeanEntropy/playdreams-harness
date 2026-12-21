// A36: on a vertically scrolling climber the rolling-median segmentation reads the scroll itself as
// overlays (measured on this fixture: 28 "screens", no base screen). The screen count is gated on a
// scroll estimate and marked unusable when scroll is detected.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildScreens as rawBuildScreens } from "./footage-screens.mjs";
import { buildScreens, estimateScroll, screenCounts } from "./footage-scroll.mjs";

const FPS = 5;
const GX = 8;
const GY = 16;
const bg = (r, c) => 128 + 90 * Math.sin(r * 1.3 + c * 0.7) * Math.cos(r * 0.37);

// A climber: a static HUD row on top, the world scrolling 0.4 rows per frame underneath.
const climber = (n = 300) =>
  Array.from({ length: n }, (_, i) => {
    const s = new Float32Array(GX * GY);
    const off = Math.floor(i * 0.4);
    for (let r = 0; r < GY; r++)
      for (let c = 0; c < GX; c++) s[r * GX + c] = r === 0 ? 40 : bg(r + off, c);
    return s;
  });

// A board game: chrome still, the play area churns in place, one popup.
const board = (n = 200) =>
  Array.from({ length: n }, (_, i) => {
    if (i >= 60 && i < 80) return Float32Array.from({ length: GX * GY }, () => 200);
    const s = new Float32Array(GX * GY);
    for (let k = 0; k < GX * GY; k++)
      s[k] = k >= 40 && k < 100 ? 60 + ((i * 37 + k * 13) % 40) : 30;
    return s;
  });

test("the fixture reproduces the defect: raw segmentation turns scroll into overlays", () => {
  const r = rawBuildScreens({ sigs: climber(), fps: FPS, durationS: 60, sceneCuts: [] });
  assert.ok(r.screens.filter((s) => !s.isBase).length > 3, "scroll read as many overlays");
});

test("estimateScroll detects the climber's scroll and not a churning board", () => {
  const up = estimateScroll(climber(), { fps: FPS });
  assert.equal(up.detected, true);
  assert.ok(up.share > 0.5, `share ${up.share}`);
  const still = estimateScroll(board(), { fps: FPS });
  assert.equal(still.detected, false, `share ${still.share}`);
});

test("buildScreens carries the scroll estimate; screenCounts marks the count unusable on scroll", () => {
  const scrolled = buildScreens({ sigs: climber(), fps: FPS, durationS: 60, sceneCuts: [] });
  assert.equal(scrolled.deviation.scroll.detected, true);
  const c = screenCounts(
    scrolled.screens.length,
    scrolled.transient.length,
    scrolled.deviation.scroll,
  );
  assert.equal(c.screens, null);
  assert.equal(c.screensMeasured, scrolled.screens.length);
  assert.match(c.screensUnusable, /vertical scroll/);
  const flat = buildScreens({ sigs: board(), fps: FPS, durationS: 40, sceneCuts: [] });
  assert.deepEqual(
    screenCounts(flat.screens.length, flat.transient.length, flat.deviation.scroll),
    {
      screens: flat.screens.length,
      transient: flat.transient.length,
    },
  );
});
