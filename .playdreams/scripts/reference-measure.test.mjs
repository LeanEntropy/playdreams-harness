import { strict as assert } from "node:assert";
import { test } from "node:test";
import { DISC_MIN_CHROMA, discChroma, isDisc } from "./reference-measure.mjs";

// reference-measure.mjs shipped WITHOUT a sibling test file — these are its first. They cover the
// disc predicate only, which is what Stage 10 changed; the rest of the module remains untested and
// that gap is real rather than closed by this file existing.

// --- opacity tolerance: a faded control is PRESENT ------------------------------------

// MEASURED PIXELS, NOT COMPUTED ONES. A first draft of this test blended a disc MEAN toward the
// backdrop arithmetically and asserted the result — and the full-opacity mean it started from,
// rgb(148,83,44), is a colour `isDisc` legitimately rejects (r-g 65 against a 1.5*(g-b) bound of
// 58.5). The mean of a shaded disc is not a colour the disc contains. These are the modal pixels
// the build actually renders, sampled off its own capture.
const LIVE_DISC = [157, 97, 49]; // modal pixel of the gear and of every bottom-bar tool
const FADED_DISC = [99, 89, 48]; // modal pixel of the back chevron at DISABLED_MODULATE alpha 0.45

test("isDisc accepts a disc drawn at reduced opacity", () => {
  assert.ok(isDisc(...LIVE_DISC), "the disc as the build renders it");
  assert.ok(isDisc(...FADED_DISC), "and the same control drawn faded — it is still present");
});

test("and still refuses the surfaces around it — the structural guards do that work", () => {
  assert.ok(!isDisc(45, 80, 45), "the green backdrop is green-led");
  assert.ok(!isDisc(72, 135, 83), "so is the tray glow");
  assert.ok(!isDisc(249, 246, 240), "the tile face is too bright");
  assert.ok(!isDisc(143, 197, 138), "and the mint HUD text is green-led");
});

test("the floor sits below the faded control and the old value sat above it", () => {
  assert.equal(DISC_MIN_CHROMA, 8);
  const fadedChroma = FADED_DISC[0] - FADED_DISC[1];
  assert.equal(fadedChroma, 10, "the faded control's modal chroma, measured");
  assert.ok(fadedChroma >= DISC_MIN_CHROMA, "which the current floor admits");
  assert.ok(fadedChroma < 16, "and the previous floor of 16 excluded — that is the bug this fixes");
  assert.ok(LIVE_DISC[0] - LIVE_DISC[1] >= 16, "while a live disc cleared either floor");
});

test("discChroma excludes the count badge, which otherwise doubles the reading", () => {
  // A 20x20 disc of one brown, with a 6x6 badge-red corner. Without the exclusion the badge's
  // r-g of 131 dominates and the control reads twice as strongly drawn as it is.
  const w = 20,
    h = 20;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const badge = x >= 14 && y < 6;
      const rgb = badge ? [186, 55, 42] : [148, 83, 44];
      data[o] = rgb[0];
      data[o + 1] = rgb[1];
      data[o + 2] = rgb[2];
      data[o + 3] = 255;
    }
  const c = discChroma({ width: w, height: h, data }, { x: 0, y: 0, w, h });
  assert.equal(c, 65, "the disc's own chroma, not the badge's 131");
});
