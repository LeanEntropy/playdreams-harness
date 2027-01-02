// The returned alpha channel is CHECKED, never trusted. An unverified cut-out is the
// still-image form of an unreviewed matte, and it reaches an export the same way.
//
// Five verdicts, not pass/fail: "no-alpha-channel" (no alpha sample at all), "fully-opaque"
// (an alpha channel exists but the border carries no transparency), "hard-binary-edge"
// (alpha is purely 0-or-255 — a hard cut with no antialiased rim), "leaky-interior" (the
// subject's own interior is partly transparent — the matte ate into the character), and
// "transparent-ok" (a genuine, plausibly matted cut-out).
import { readFileSync } from "node:fs";
import { decodePng } from "./png-codec.mjs";

export const ALPHA_THRESHOLDS = {
  borderPx: 2,
  borderTransparentMin: 0.9,
  interiorOpaqueMin: 0.99,
  edgePartialMin: 0.01,
};

const A = (data, i) => data[i * 4 + 3];

// True for a pixel within `radius` (Chebyshev distance, i.e. a square window) of a fully
// transparent one. A single-hop 4-neighbor test only catches the outermost ring of an
// antialiased edge: a 2px-wide AA band (a realistic matte softness) leaves its inner ring
// more than one hop from any exact-zero pixel, so those partial-alpha pixels were being
// miscounted as "interior" and dragging interiorOpaque below its floor even for a genuinely
// clean cut-out. Reusing `borderPx` as this radius keeps one tunable "how many pixels of
// margin/blur we tolerate" constant instead of inventing a second one.
function nearBackground(data, w, h, x, y, radius) {
  for (let dy = -radius; dy <= radius; dy++) {
    const ny = y + dy;
    if (ny < 0 || ny >= h) continue;
    for (let dx = -radius; dx <= radius; dx++) {
      const nx = x + dx;
      if (nx < 0 || nx >= w) continue;
      if (A(data, ny * w + nx) === 0) return true;
    }
  }
  return false;
}

// `decoded.channels` is a hand-built-fixture convention, not something decodePng ever sets:
// png-codec.mjs always upsamples to flat RGBA and fills alpha=255 for a source PNG that had
// no alpha sample, so it never reports the original color type. That means this branch is
// reachable for a directly-constructed `decoded` object (as in the test corpus) but NOT for
// a real file decoded via verifyAlphaFile — a real no-alpha PNG comes out looking identical
// to a genuinely fully-opaque RGBA one and is graded "fully-opaque" instead. Channels 1
// (gray) and 3 (RGB) carry no alpha sample; 2 (gray+alpha) and 4 (RGBA) do.
function hasNoAlphaChannel({ width, height, data, channels }) {
  if (channels === 1 || channels === 3) return true;
  return data.length < width * height * 4;
}

export function verifyAlpha(decoded, opts = {}) {
  const { requireTransparent = true, thresholds = ALPHA_THRESHOLDS } = opts;
  const { width: w, height: h, data } = decoded;
  const fail = (verdict, failure, checks) => ({ ok: false, verdict, checks, failure });

  if (hasNoAlphaChannel(decoded))
    return fail("no-alpha-channel", "the returned image carries no alpha channel", {
      borderTransparent: 0,
      interiorOpaque: 0,
      edgePartial: 0,
    });

  // Pass 1: the border ring. Pixel (0,0) is always on it for any w,h >= 1, so borderTotal
  // is never 0 — the ternary below is a belt-and-braces guard, not a live path.
  let borderTotal = 0;
  let borderClear = 0;
  let opaqueCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = A(data, y * w + x);
      if (a > 0) opaqueCount++;
      const onBorder =
        x < thresholds.borderPx ||
        y < thresholds.borderPx ||
        x >= w - thresholds.borderPx ||
        y >= h - thresholds.borderPx;
      if (onBorder) {
        borderTotal++;
        if (a === 0) borderClear++;
      }
    }
  }
  const borderTransparent = borderTotal ? borderClear / borderTotal : 0;

  // Pass 2: edge vs. interior. An "edge" pixel carries alpha AND lies within the border-ring
  // radius of a fully transparent pixel still inside the frame; everything else that carries
  // alpha is "interior". A subject that runs off the canvas (no in-frame transparent pixel
  // within radius along that side) is left as interior — we can't observe a soft transition
  // past the crop, so we don't invent one either way.
  let edge = 0;
  let edgePartialCount = 0;
  let interior = 0;
  let interiorOpaqueCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = A(data, y * w + x);
      if (a === 0) continue;
      if (nearBackground(data, w, h, x, y, thresholds.borderPx)) {
        edge++;
        if (a < 255) edgePartialCount++;
      } else {
        interior++;
        if (a >= 255) interiorOpaqueCount++;
      }
    }
  }
  const checks = {
    borderTransparent,
    // 0, never NaN, when there is nothing to sample (a blank image, or a subject thin
    // enough that every opaque pixel touches its own transparent rim). The gates below
    // never let that bare 0 masquerade as a measured failure — see the `interior > 0`
    // guard on the leaky-interior check.
    interiorOpaque: interior ? interiorOpaqueCount / interior : 0,
    edgePartial: edge ? edgePartialCount / edge : 0,
  };

  if (!requireTransparent) return { ok: true, verdict: "opaque-ok", checks, failure: null };

  if (opaqueCount === w * h || borderTransparent < thresholds.borderTransparentMin)
    return fail(
      "fully-opaque",
      `transparent background requested, but only ${(borderTransparent * 100).toFixed(1)}% of the border is transparent (need ${(thresholds.borderTransparentMin * 100).toFixed(0)}%)`,
      checks,
    );

  // interior === 0 means there is no subject core to grade at all — not that 0% of it is
  // opaque. Failing that vacuously would reject every image too small or too thin to have a
  // true interior, including ones with a perfectly clean edge.
  if (interior > 0 && checks.interiorOpaque < thresholds.interiorOpaqueMin)
    return fail(
      "leaky-interior",
      `the subject's interior is only ${(checks.interiorOpaque * 100).toFixed(1)}% fully opaque (need ${(thresholds.interiorOpaqueMin * 100).toFixed(0)}%)`,
      checks,
    );

  if (checks.edgePartial < thresholds.edgePartialMin)
    return fail(
      "hard-binary-edge",
      `the edge has ${(checks.edgePartial * 100).toFixed(2)}% partial alpha (need ${(thresholds.edgePartialMin * 100).toFixed(0)}%): this is a hard binary cut, not an alpha channel`,
      checks,
    );

  return { ok: true, verdict: "transparent-ok", checks, failure: null };
}

export function verifyAlphaFile(path, opts = {}) {
  return verifyAlpha(decodePng(readFileSync(path)), opts);
}
