// video-read-frame — the PIXEL-DOMAIN gate a `/read-video` frame-selection helper is conjoined
// with (design D10c).
//
// Its own file, and not part of `video-read-record.mjs`, because it is the only function in S2 that
// looks at pixels rather than at a record — and because D7's later frame-selection helpers, the
// ones this exists to gate, land here beside it.
//
// "No such shared predicate exists in .playdreams/scripts today" is the design's finding, and the
// reason it must be shared rather than described: a predicate that had already rejected the naive
// luma test IN WRITING was re-derived downstream and made the same mistake.

/**
 * Is the screen in this frame in a NORMAL render state? Conjoin it with ANY predicate that selects
 * a frame by content — transitions and overlays are precisely the frames that MAXIMISE naive
 * emptiness scores. A "how exposed is the backdrop?" test counting dark-green pixels once reported
 * a transition fade, where the whole screen goes flat dark green, as 100% backdrop; another clip's
 * top-ranked "emptiest board" was the Options panel washing the board green. A predicate that had
 * already rejected the naive luma test IN WRITING was re-derived downstream and made the same
 * mistake, which is why this is a shared function and not a paragraph.
 *
 * `frame` is `{ width, height, pixel(x, y) -> [r, g, b] }` — an ACCESSOR, not a decoded buffer, so
 * this module stays zero-dependency and every case below is assertable without a PNG decoder.
 * `litBand` is a normalized `{x, y, w, h}` box (optionally `minLuma`/`maxLuma`) taken from the
 * READ'S OWN layout — a persistent-chrome component the analyser already found, never a constant
 * lifted off another game's corpus (D3a).
 *
 * DELIBERATELY WEAK, AND IT SAYS SO: it detects a full-screen wash and a fade. It does not detect a
 * subtle overlay, a partial dim, a paused frame or a modal that leaves the chrome lit. FAILS CLOSED
 * with no lit band — a gate that cannot fail is not a gate.
 */
export function isNormalRenderState(
  frame,
  { litBand, washMaxSpread = 10, minLitLuma = 24, maxLitLuma = 248, grid = 16 } = {},
) {
  if (!frame || !(frame.width > 0) || !(frame.height > 0) || typeof frame.pixel !== "function")
    return {
      ok: false,
      reason: "no frame supplied — `{width, height, pixel(x,y)}` is the whole interface",
    };
  if (!litBand || ![litBand.x, litBand.y, litBand.w, litBand.h].every((n) => typeof n === "number"))
    return {
      ok: false,
      reason:
        "no litBand supplied — take it from this read's own layout. A render-state gate with no known-lit region cannot fail, and a gate that cannot fail is not one.",
    };

  const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const sample = (x0, y0, w, h) => {
    const out = [];
    for (let i = 0; i < grid; i++)
      for (let j = 0; j < grid; j++) {
        const x = Math.max(0, Math.min(frame.width - 1, Math.floor(x0 + ((i + 0.5) / grid) * w)));
        const y = Math.max(0, Math.min(frame.height - 1, Math.floor(y0 + ((j + 0.5) / grid) * h)));
        out.push(frame.pixel(x, y) ?? [0, 0, 0]);
      }
    return out;
  };

  // A wash is FLAT IN COLOUR, not merely dark: the per-channel spread over the whole frame
  // collapses. Testing luma alone would miss a saturated wash that happens to average mid-grey.
  const all = sample(0, 0, frame.width, frame.height);
  const spread = [0, 1, 2].map((c) => {
    const v = all.map((px) => px[c]);
    return Math.max(...v) - Math.min(...v);
  });
  if (Math.max(...spread) <= washMaxSpread)
    return {
      ok: false,
      spread,
      reason: `full-screen wash or fade: the per-channel spread over the whole frame is ${spread.join("/")}, at or under ${washMaxSpread} — every sampled pixel is one colour`,
    };

  const band = sample(
    litBand.x * frame.width,
    litBand.y * frame.height,
    litBand.w * frame.width,
    litBand.h * frame.height,
  );
  const mean = band.reduce((a, px) => a + luma(px), 0) / band.length;
  const lo = litBand.minLuma ?? minLitLuma;
  const hi = litBand.maxLuma ?? maxLitLuma;
  if (mean < lo || mean > hi)
    return {
      ok: false,
      litLuma: mean,
      spread,
      reason: `the lit band's mean luma is ${mean.toFixed(1)}, outside its normal range ${lo}..${hi} — the screen is mid-fade, blown out, or under a full-screen overlay`,
    };
  return { ok: true, litLuma: mean, spread };
}

// ── D10a: screen identity — prove the frame before reading a number off it ────
//
// "THE RIGHT PROPERTY ON THE WRONG FRAME" is the single most repeated failure of the prior exercise.
// It happened three ways: a tile count measured on a frame with no evidence a level had started; two
// people measuring `f_0040` from two different extractions of one clip and disagreeing while both
// citations were correct; and two art crops taken from a frame whose own HUD read Level 2 in a game
// that themes per level, shipping a cyan element onto a green screen.
//
// So a measurement DECLARES the screen it stands on — an expected element census and the expected
// state readouts — and the declaration is checked against the cited frame's PIXELS before the number
// may be emitted. It is calibration-free by construction: every box comes from the read's OWN layout
// and every parameter from the analyser's own `LAYOUT_DEFAULTS`, so nothing here is a constant lifted
// off another game's corpus.
//
// WHAT IT CAN AND CANNOT SAY, stated so it is not oversold. The census re-counts items in a layout
// box with the analyser's own fill-profile instrument, transferred to this frame's scale. The readout
// check proves the region the reader claims to have READ A STRING off carries ink on this frame — it
// cannot read the string; there is no OCR here and there will not be one. `progressReadout` stays
// what D3b makes it: a string a human read, checked for being readable somewhere real.
import { LAYOUT_DEFAULTS } from "./footage-reference-layout.mjs";
import { boxColumnFillProfile, profileRuns } from "./footage-regions.mjs";
import { innerBox } from "./footage-slots.mjs";

/** `{width,height,data}` (what `decodePng` returns) -> the `{pixel(x,y)}` accessor D10c takes. */
export const pixelsOf = (frame) =>
  frame?.pixel
    ? frame
    : {
        width: frame.width,
        height: frame.height,
        pixel: (x, y) => {
          const i = (y * frame.width + x) * 4;
          return [frame.data[i], frame.data[i + 1], frame.data[i + 2]];
        },
      };

/**
 * A layout box, in the pixels of a SWEEP frame.
 *
 * THIS IS THE ~0.046 SHIFT, AS CODE. A layout box is normalized against the CROPPED analysis frame;
 * a sweep frame still carries its letterbox. Applying the box directly reproduces exactly the defect
 * D6b measured — 23 rows of bar at the top and 16 at the bottom moved every measured y by about
 * 0.046 against a 0.043 tolerance, uniformly, while nothing had moved. So the crop is added back
 * first, in the analyser's own bar units, and only then scaled into this frame.
 *
 * It is NOT the forbidden cross-grid arithmetic (D6a rule 3): that rule is about TIME, where VFR
 * makes the two timelines diverge. A normalized box is a spatial statement about one video, and the
 * only thing between the two spellings of it is the crop.
 */
export function layoutBoxToFrame(box, grid, frame) {
  const size = grid?.analysisSize;
  const bars = grid?.crop?.bars ?? {};
  if (!(size?.w > 0) || !(size?.h > 0) || !(frame?.width > 0) || !(frame?.height > 0)) return null;
  if (!box || ![box.x, box.y, box.w, box.h].every((n) => typeof n === "number")) return null;
  const fullW = size.w + (bars.left ?? 0) + (bars.right ?? 0);
  const fullH = size.h + (bars.top ?? 0) + (bars.bottom ?? 0);
  const px = (v, full, dim) => Math.round((v / full) * dim);
  const x = Math.max(
    0,
    Math.min(frame.width - 3, px((bars.left ?? 0) + box.x * size.w, fullW, frame.width)),
  );
  const y = Math.max(
    0,
    Math.min(frame.height - 3, px((bars.top ?? 0) + box.y * size.h, fullH, frame.height)),
  );
  return {
    x,
    y,
    w: Math.min(Math.max(3, px(box.w * size.w, fullW, frame.width)), frame.width - x),
    h: Math.min(Math.max(3, px(box.h * size.h, fullH, frame.height)), frame.height - y),
  };
}

/**
 * The items inside one box on ONE frame, counted with the analyser's own instrument.
 *
 * `countSlots` cannot be used here and the reason is worth stating: its `countable` test is
 * `observedMax >= 2 && observedMin <= 1`, a fill-and-empty transition ACROSS frames, so on a single
 * frame it is false by construction. What transfers is the layer under it — the fill profile and its
 * run segmentation — with the run parameters scaled from analysis pixels into this frame's pixels.
 * `bridge` is the analyser's own `closeRx`, the parameter whose job is to "fuse glyphs into a
 * readout"; unscaled, a native-resolution frame splits one item into several and over-counts.
 *
 * ITS OWN CEILING, MEASURED WHILE BUILDING IT: `boxColumnFillProfile` takes the box's MODAL luma as
 * the background, so a band whose items cover more than half of it inverts — the gaps between the
 * items become the runs, and N items read as N-1. A census is a coarse check on a mostly-empty band,
 * not a slot counter, and a disagreement it produces is a reason to look, exactly as D6b says.
 */
export function censusCount(frame, boxPx, { scale = 1, closeRx = LAYOUT_DEFAULTS.closeRx } = {}) {
  const inner = innerBox(boxPx);
  const profile = boxColumnFillProfile(frame, inner, { tol: LAYOUT_DEFAULTS.inkTol });
  const runs = profileRuns(profile, {
    threshold: Math.max(2, Math.round(inner.h * 0.4)),
    minRun: Math.max(2, Math.round(2 * scale)),
    bridge: Math.max(2, Math.round((closeRx ?? LAYOUT_DEFAULTS.closeRx) * scale)),
  });
  return { count: runs.length, runs: runs.map((r) => [r.start, r.end]), inner };
}

/** The lit band D10c refuses to work without: the screen's own persistent chrome, never a constant. */
export function litBandFor(screen, componentId = null) {
  const comps = screen?.components ?? [];
  if (componentId) return comps.find((c) => c.id === componentId) ?? null;
  return comps.find((c) => c.type === "static-chrome") ?? null;
}

const isStr = (v) => typeof v === "string" && v.trim() !== "";

/**
 * Check one declaration against one frame.
 *
 * @returns `{ok:true, checks}` | `{ok:false, checks, reasons}` | `{unverifiable:true, reason}` —
 *          the third when the gate itself could not be applied (no decoded frame, no lit band),
 *          which is not the same answer as "the frame is the wrong frame".
 */
export function screenIdentity(frame, decl, { screen, grid } = {}) {
  if (!frame?.data || !(frame.width > 0))
    return {
      unverifiable: true,
      reason:
        "the cited frame could not be decoded — there are no pixels to check the declaration against",
    };
  const comps = new Map((screen?.components ?? []).map((c) => [c.id, c]));
  const lit = litBandFor(screen, decl?.litBandComponentId ?? null);
  if (!lit)
    return {
      unverifiable: true,
      reason: `screen "${screen?.id ?? "?"}" carries no static-chrome component to use as a lit band and the declaration names none (litBandComponentId) — a render-state gate with no known-lit region cannot fail, and a gate that cannot fail is not one`,
    };
  const litPx = layoutBoxToFrame(lit.box, grid, frame);
  if (!litPx)
    return {
      unverifiable: true,
      reason:
        "the recorded layout grid carries no analysisSize, so no layout box maps into this frame",
    };
  const scale = frame.width / Math.max(1, grid?.analysisSize?.w ?? frame.width);
  const checks = [];
  const reasons = [];

  const rs = isNormalRenderState(pixelsOf(frame), {
    litBand: {
      x: litPx.x / frame.width,
      y: litPx.y / frame.height,
      w: litPx.w / frame.width,
      h: litPx.h / frame.height,
    },
  });
  checks.push({ check: "render-state", ok: rs.ok, litBand: lit.id });
  if (!rs.ok)
    reasons.push(
      `the cited frame is not in a normal render state (${rs.reason}) — transitions and overlays are precisely the frames a content predicate ranks highest, and a census taken on one measures the overlay`,
    );

  for (const [i, e] of (decl?.census ?? []).entries()) {
    const c = comps.get(e?.componentId);
    if (!c) {
      reasons.push(
        `census[${i}] names component "${e?.componentId ?? "?"}", which is not on screen "${screen?.id ?? "?"}" in this read's layout — a census band comes from the read's OWN layout, never from a remembered box`,
      );
      continue;
    }
    const got = censusCount(frame, layoutBoxToFrame(c.box, grid, frame), {
      scale,
      closeRx: grid?.closeRx,
    });
    const ok = got.count === e.expect;
    checks.push({ check: "census", componentId: c.id, expect: e.expect, got: got.count, ok });
    if (!ok)
      reasons.push(
        `census[${i}] (${c.id}${isStr(e.label) ? `, "${e.label}"` : ""}) declares ${e.expect} item(s) and the cited frame shows ${got.count} — either this is not the screen the declaration names, or the count sits at the instrument's resolution limit (D6b)`,
      );
  }

  for (const [i, r] of (decl?.readouts ?? []).entries()) {
    const c = comps.get(r?.componentId);
    if (!c) {
      reasons.push(
        `readouts[${i}] names component "${r?.componentId ?? "?"}", which is not on screen "${screen?.id ?? "?"}" in this read's layout`,
      );
      continue;
    }
    if (!isStr(r?.reads)) {
      reasons.push(
        `readouts[${i}] (${c.id}) declares no "reads" string — a readout is what a human READ off this frame (D3b), and an empty one states nothing`,
      );
      continue;
    }
    const ink = censusCount(frame, layoutBoxToFrame(c.box, grid, frame), {
      scale,
      closeRx: grid?.closeRx,
    });
    const ok = ink.count > 0;
    checks.push({ check: "readout", componentId: c.id, reads: r.reads, ink: ink.count, ok });
    if (!ok)
      reasons.push(
        `readouts[${i}] (${c.id}) declares this frame reads "${r.reads}", and that region carries NO ink on it — the string was read off a blank box, so it was read somewhere else`,
      );
  }

  return reasons.length ? { ok: false, checks, reasons } : { ok: true, checks };
}
