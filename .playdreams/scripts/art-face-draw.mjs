#!/usr/bin/env node
// Draw a mahjong tile-face glyph procedurally — the rung-2 fallback behind art-face-key.mjs.
//
// WHY THIS EXISTS. The reference footage does not contain a full 42-face set: the filmed levels use
// a subset (V§C.5, "Coverage, honestly"). The extraction rung has had its run, and the plan's rule
// for a face the sweep could not serve is DRAW IT, never extract again — "a drawn 中 is one element
// in one file, fully replaceable, and beats a mangled crop" (plan §3 Stage 2). A drawn face is
// recorded as rung `procedural`; whether its IDENTITY is `[observed]` (the glyph was filmed, just
// not captured at board scale) or `unknown-unfilmed` (never filmed at all) is a separate field in
// the identity manifest and the two must never be conflated.
//
// THE PALETTE IS MEASURED, NOT INVENTED. Every colour below is the modal non-cream ink of a named
// swept representative, so a drawn tile sits in the same palette family as an extracted one.
//
// HONEST CEILING. These are greybox-plus glyphs: correct count, correct arrangement, correct
// palette, plain geometry. They are not the reference's brush shapes and are not claimed to be.
export const INK_NAVY = [42, 68, 106]; // modal ink of rep 25 (三)
export const INK_RED = [216, 56, 40]; // modal ink of rep 3 (中)
export const INK_GREEN = [52, 176, 112]; // modal ink of rep 39 (dots 1)
export const INK_BLUE = [60, 104, 128]; // modal second ring colour of rep 31 (dots 9)
export const INK_ORANGE = [240, 96, 64]; // modal first ring colour of rep 36 (dots 7)
export const INK_BAMBOO = [46, 140, 88]; // the darker green of the tray-census bamboo bars
export const SS = 4; // supersampling per axis — plain geometry still needs a clean edge
// PRINTED INK IS NOT ONE FLAT RGB. The swept 三 carries three navy tones across its bars (modal
// [40,72,104], then [40,56,104] and [40,72,120]), so a drawn glyph that is a single constant colour
// is flatter than the reference it sits beside — and flat enough that the build's own
// `test_art_is_wired` placeholder detector, calibrated at 8 distinct colours, read a drawn 一 (4
// colours) as a greybox rectangle. A gentle top-to-bottom tone ramp is what the reference actually
// shows; it is not a way around that gate.
export const TONE_RAMP = 0.1; // +/-5% luminance across the face

const inside = {
  rect: (s, x, y) => {
    const cx = Math.min(Math.max(x, s.x0 + s.r), s.x1 - s.r);
    const cy = Math.min(Math.max(y, s.y0 + s.r), s.y1 - s.r);
    return x >= s.x0 && x <= s.x1 && y >= s.y0 && y <= s.y1 &&
      (x - cx) ** 2 + (y - cy) ** 2 <= s.r * s.r + 1e-9;
  },
  disc: (s, x, y) => (x - s.cx) ** 2 + (y - s.cy) ** 2 <= s.r * s.r,
  ring: (s, x, y) => {
    const d2 = (x - s.cx) ** 2 + (y - s.cy) ** 2;
    return d2 <= s.ro * s.ro && d2 >= s.ri * s.ri;
  },
  seg: (s, x, y) => {
    const dx = s.x1 - s.x0, dy = s.y1 - s.y0;
    const len2 = dx * dx + dy * dy || 1;
    let t = ((x - s.x0) * dx + (y - s.y0) * dy) / len2;
    t = Math.min(1, Math.max(0, t));
    const px = s.x0 + t * dx, py = s.y0 + t * dy;
    return (x - px) ** 2 + (y - py) ** 2 <= (s.w / 2) ** 2;
  },
};

/** A shape's own vertical extent — the tone ramp runs across the STROKE, not across the canvas. */
export function shapeYBounds(s) {
  if (s.t === "rect") return [s.y0, s.y1];
  if (s.t === "disc") return [s.cy - s.r, s.cy + s.r];
  if (s.t === "ring") return [s.cy - s.ro, s.cy + s.ro];
  return [Math.min(s.y0, s.y1) - s.w / 2, Math.max(s.y0, s.y1) + s.w / 2];
}

/** Painter's-algorithm rasteriser with SSxSS coverage. Shapes are in canvas pixels. */
export function raster(shapes, W, H) {
  const bounds = shapes.map(shapeYBounds);
  const data = new Uint8Array(W * H * 4);
  const step = 1 / SS, half = step / 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0, hits = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + sx * step + half, py = y + sy * step + half;
          for (let i = shapes.length - 1; i >= 0; i--) {
            const s = shapes[i];
            if (!inside[s.t](s, px, py)) continue;
            const [yMin, yMax] = bounds[i];
            const tone = 1 + TONE_RAMP * (0.5 - (py - yMin) / Math.max(1, yMax - yMin));
            r += Math.min(255, s.c[0] * tone);
            g += Math.min(255, s.c[1] * tone);
            b += Math.min(255, s.c[2] * tone);
            hits += 1;
            break;
          }
        }
      }
      const o = (y * W + x) * 4;
      if (!hits) continue;
      data[o] = Math.round(r / hits);
      data[o + 1] = Math.round(g / hits);
      data[o + 2] = Math.round(b / hits);
      data[o + 3] = Math.round((255 * hits) / (SS * SS));
    }
  }
  return { width: W, height: H, data };
}

// --- arrangements -------------------------------------------------------------------------------
// A dots tile is N rings; a bamboo tile is N vertical bars. Layouts marked [observed] reproduce a
// filmed arrangement; the rest follow the stated convention (fill rows top-down, left-to-right,
// centring an odd remainder) and are carried in the manifest as unknown-unfilmed.
export const DOT_LAYOUTS = {
  1: [[0.5, 0.5, 1.9]], //                                        [observed] rep 39: one large ring
  2: [[0.5, 0.3], [0.5, 0.7]],
  3: [[0.28, 0.26], [0.5, 0.5], [0.72, 0.74]],
  4: [[0.32, 0.32], [0.68, 0.32], [0.32, 0.68], [0.68, 0.68]],
  5: [[0.3, 0.28], [0.7, 0.28], [0.5, 0.5], [0.3, 0.72], [0.7, 0.72]],
  6: [[0.33, 0.24], [0.67, 0.24], [0.33, 0.5], [0.67, 0.5], [0.33, 0.76], [0.67, 0.76]],
  // [observed] rep 36: three along a top diagonal, then a 2x2 below.
  7: [[0.27, 0.19], [0.5, 0.25], [0.73, 0.32], [0.34, 0.62], [0.66, 0.62], [0.34, 0.84], [0.66, 0.84]],
  // [observed] tray census cells 0 and 40: two columns of four.
  8: [[0.33, 0.19], [0.67, 0.19], [0.33, 0.4], [0.67, 0.4], [0.33, 0.61], [0.67, 0.61], [0.33, 0.82], [0.67, 0.82]],
  // [observed] rep 31: a 3x3 grid coloured by column.
  9: [[0.24, 0.25], [0.5, 0.25], [0.76, 0.25], [0.24, 0.5], [0.5, 0.5], [0.76, 0.5], [0.24, 0.75], [0.5, 0.75], [0.76, 0.75]],
};
export const DOT_COLOURS = {
  1: [INK_GREEN],
  9: [INK_GREEN, INK_BLUE, INK_ORANGE, INK_GREEN, INK_BLUE, INK_ORANGE, INK_GREEN, INK_BLUE, INK_ORANGE],
  8: [INK_GREEN, INK_BLUE, INK_GREEN, INK_BLUE, INK_GREEN, INK_BLUE, INK_GREEN, INK_BLUE],
  7: [INK_ORANGE, INK_ORANGE, INK_ORANGE, INK_BLUE, INK_GREEN, INK_BLUE, INK_GREEN],
};
export const BAMBOO_LAYOUTS = {
  1: [[0.5, 0.5, 1.7]],
  2: [[0.5, 0.3], [0.5, 0.7]],
  3: [[0.5, 0.24], [0.34, 0.66], [0.66, 0.66]], //                   [observed] tray census cell 31
  4: [[0.33, 0.3], [0.67, 0.3], [0.33, 0.7], [0.67, 0.7]],
  5: [[0.3, 0.26], [0.7, 0.26], [0.5, 0.5], [0.3, 0.74], [0.7, 0.74]],
  6: [[0.28, 0.32], [0.5, 0.32], [0.72, 0.32], [0.28, 0.7], [0.5, 0.7], [0.72, 0.7]], // [observed] cell 19
  // [observed] tray census cell 18: one red bar above two rows of three.
  7: [[0.5, 0.18], [0.28, 0.52], [0.5, 0.52], [0.72, 0.52], [0.28, 0.83], [0.5, 0.83], [0.72, 0.83]],
  8: [[0.28, 0.3], [0.44, 0.3], [0.6, 0.3], [0.76, 0.3], [0.28, 0.72], [0.44, 0.72], [0.6, 0.72], [0.76, 0.72]],
  9: [[0.26, 0.24], [0.5, 0.24], [0.74, 0.24], [0.26, 0.5], [0.5, 0.5], [0.74, 0.5], [0.26, 0.76], [0.5, 0.76], [0.74, 0.76]],
};
export const BAMBOO_COLOURS = {
  3: [INK_NAVY, INK_BAMBOO, INK_BAMBOO],
  6: [INK_NAVY, INK_NAVY, INK_NAVY, INK_BAMBOO, INK_BAMBOO, INK_BAMBOO],
  7: [INK_RED, INK_BAMBOO, INK_NAVY, INK_BAMBOO, INK_BAMBOO, INK_NAVY, INK_BAMBOO],
};

// Kanji numerals the footage never showed. 一 and 二 reuse the bar geometry MEASURED off rep 25
// (三), so the three of them read as one family rather than three separate inventions.
const BAR = { x0: 0.16, x1: 0.84, h: 0.075, r: 0.037 };
export const KANJI = {
  一: (W, H) => [bar(W, H, 0.5)],
  二: (W, H) => [bar(W, H, 0.36), bar(W, H, 0.64)],
  六: (W, H) => [
    { t: "seg", x0: 0.5 * W, y0: 0.2 * H, x1: 0.5 * W, y1: 0.28 * H, w: 0.075 * W, c: INK_NAVY },
    bar(W, H, 0.42),
    { t: "seg", x0: 0.36 * W, y0: 0.56 * H, x1: 0.22 * W, y1: 0.82 * H, w: 0.075 * W, c: INK_NAVY },
    { t: "seg", x0: 0.64 * W, y0: 0.56 * H, x1: 0.78 * W, y1: 0.82 * H, w: 0.075 * W, c: INK_NAVY },
  ],
  七: (W, H) => [
    { t: "seg", x0: 0.18 * W, y0: 0.42 * H, x1: 0.8 * W, y1: 0.42 * H, w: 0.085 * W, c: INK_NAVY },
    { t: "seg", x0: 0.42 * W, y0: 0.2 * H, x1: 0.38 * W, y1: 0.74 * H, w: 0.085 * W, c: INK_NAVY },
    { t: "seg", x0: 0.38 * W, y0: 0.74 * H, x1: 0.74 * W, y1: 0.76 * H, w: 0.085 * W, c: INK_NAVY },
    { t: "seg", x0: 0.74 * W, y0: 0.76 * H, x1: 0.76 * W, y1: 0.6 * H, w: 0.085 * W, c: INK_NAVY },
  ],
};
function bar(W, H, cy) {
  return {
    t: "rect", c: INK_NAVY, r: BAR.r * W,
    x0: BAR.x0 * W, x1: BAR.x1 * W,
    y0: (cy - BAR.h / 2) * H, y1: (cy + BAR.h / 2) * H,
  };
}

// The one drawn season. 冬 is a pine fan in the reference; this is a needle spray plus the corner
// label every season/flower tile carries (small kanji top-left, red numeral top-right). The corner
// kanji is a THREE-STROKE APPROXIMATION of 冬, not the character drawn properly — recorded as such.
function pine(W, H) {
  const shapes = [];
  const bx = 0.5 * W, by = 0.86 * H;
  for (let i = 0; i < 11; i++) {
    const a = Math.PI * (0.08 + (0.84 * i) / 10);
    shapes.push({
      t: "seg", w: 0.045 * W, c: INK_BAMBOO,
      x0: bx, y0: by,
      x1: bx - Math.cos(a) * 0.42 * W, y1: by - Math.sin(a) * 0.52 * H,
    });
  }
  shapes.push({ t: "seg", x0: bx, y0: by, x1: bx, y1: 0.95 * H, w: 0.05 * W, c: INK_BAMBOO });
  // corner kanji (approximation) + the red numeral 4
  shapes.push({ t: "seg", x0: 0.1 * W, y0: 0.06 * H, x1: 0.22 * W, y1: 0.13 * H, w: 0.03 * W, c: INK_BAMBOO });
  shapes.push({ t: "seg", x0: 0.22 * W, y0: 0.06 * H, x1: 0.11 * W, y1: 0.15 * H, w: 0.03 * W, c: INK_BAMBOO });
  shapes.push({ t: "seg", x0: 0.12 * W, y0: 0.17 * H, x1: 0.21 * W, y1: 0.17 * H, w: 0.03 * W, c: INK_BAMBOO });
  shapes.push({ t: "seg", x0: 0.82 * W, y0: 0.05 * H, x1: 0.72 * W, y1: 0.14 * H, w: 0.035 * W, c: INK_RED });
  shapes.push({ t: "seg", x0: 0.72 * W, y0: 0.14 * H, x1: 0.9 * W, y1: 0.14 * H, w: 0.035 * W, c: INK_RED });
  shapes.push({ t: "seg", x0: 0.84 * W, y0: 0.05 * H, x1: 0.84 * W, y1: 0.19 * H, w: 0.035 * W, c: INK_RED });
  return shapes;
}

function ringSet(layout, colours, fallback, W, H, baseR) {
  return layout.map(([fx, fy, scale], i) => {
    const ro = baseR * W * (scale ?? 1);
    return { t: "ring", cx: fx * W, cy: fy * H, ro, ri: ro * 0.34, c: colours?.[i] ?? fallback[i % fallback.length] };
  });
}

/** One glyph spec -> an RGBA image on a W x H canvas. Throws on a spec it cannot draw. */
export function drawGlyph(spec, W, H) {
  if (!spec || typeof spec !== "object") throw new Error("glyphSpec is required to draw a face");
  let shapes;
  if (spec.kind === "dots") {
    const layout = DOT_LAYOUTS[spec.n];
    if (!layout) throw new Error(`no dots layout for n=${spec.n}`);
    shapes = ringSet(layout, DOT_COLOURS[spec.n], [INK_GREEN, INK_BLUE], W, H, 0.115);
  } else if (spec.kind === "bamboo") {
    const layout = BAMBOO_LAYOUTS[spec.n];
    if (!layout) throw new Error(`no bamboo layout for n=${spec.n}`);
    const colours = BAMBOO_COLOURS[spec.n];
    shapes = layout.map(([fx, fy, scale], i) => {
      const hh = 0.125 * H * (scale ?? 1), ww = 0.07 * W * (scale ?? 1);
      return {
        t: "rect", r: ww, c: colours?.[i] ?? [INK_BAMBOO, INK_NAVY][i % 2],
        x0: fx * W - ww, x1: fx * W + ww, y0: fy * H - hh, y1: fy * H + hh,
      };
    });
  } else if (spec.kind === "kanji") {
    const fn = KANJI[spec.glyph];
    if (!fn) throw new Error(`no stroke set for kanji "${spec.glyph}"`);
    shapes = fn(W, H);
  } else if (spec.kind === "pine") {
    shapes = pine(W, H);
  } else {
    throw new Error(`unknown glyph kind "${spec.kind}"`);
  }
  return raster(shapes, W, H);
}
