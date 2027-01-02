// Pure band-option logic for `marketing-shots.mjs bake` (I102): explicit band height, caption stroke,
// multi-line captions, and the store's tagline-band cap. Kept out of marketing-shots.mjs (already far
// over the 300-line cap) and out of the baker (which only renders). Zero-dep, no I/O.

// Fallback cap when a spec declares none. Play's phoneScreenshots carries `taglineBand.maxHeightPct`.
export const DEFAULT_BAND_CAP_PCT = 0.2;
const DEFAULT_HEIGHT_PCT = 0.2; // mirrors BAND_DEFAULTS.heightPct in store-image-baker.mjs
const DEFAULT_STROKE_COLOR = "#000000";

// `--band-height` accepts a fraction ("0.15"), a percent ("15%") or pixels ("300px" / "300").
// A bare number above 1 is pixels; a bare number in (0, 1] is a fraction.
export function parseBandHeight(raw) {
  const s = String(raw ?? "").trim();
  const bad = () => {
    throw new Error(
      `--band-height must be a fraction (0.15), percent (15%) or pixels (300px); got "${raw}"`,
    );
  };
  let m = /^(\d+(?:\.\d+)?)%$/.exec(s);
  if (m) {
    const pct = Number(m[1]) / 100;
    if (!(pct > 0 && pct <= 1)) bad();
    return { heightPct: pct };
  }
  m = /^(\d+)px$/.exec(s);
  if (m) {
    const px = Number(m[1]);
    if (!(px > 0)) bad();
    return { heightPx: px };
  }
  if (!/^\d+(?:\.\d+)?$/.test(s)) bad();
  const n = Number(s);
  if (n > 0 && n <= 1) return { heightPct: n };
  if (Number.isInteger(n) && n > 1) return { heightPx: n };
  return bad();
}

// The band's pixel height on an image of `imageHeight`: explicit px wins, else the fraction.
export function computeBandHeight(imageHeight, band = {}) {
  if (Number.isFinite(band.heightPx)) return Math.max(1, Math.round(band.heightPx));
  const pct = Number.isFinite(band.heightPct) ? band.heightPct : DEFAULT_HEIGHT_PCT;
  return Math.max(1, Math.round(imageHeight * pct));
}

// The tagline-band cap a store spec declares on any of its assets (Play: phoneScreenshots).
export function bandCapFor(spec) {
  const a = (spec?.assets ?? []).find((x) => Number.isFinite(x?.taglineBand?.maxHeightPct));
  return a ? a.taglineBand.maxHeightPct : DEFAULT_BAND_CAP_PCT;
}

// Advisory: does the band on an image of `imageHeight` stay within `capPct` of the frame height?
export function checkBandCap(imageHeight, band, capPct = DEFAULT_BAND_CAP_PCT) {
  const heightPx = computeBandHeight(imageHeight, band);
  const pct = heightPx / imageHeight;
  const ok = pct <= capPct + 1e-9;
  return {
    heightPx,
    pct,
    capPct,
    ok,
    warning: ok
      ? null
      : `band ${heightPx}px is ${(pct * 100).toFixed(1)}% of a ${imageHeight}px frame — over the ${Math.round(capPct * 100)}% cap; it hides gameplay the listing must show`,
  };
}

// `--stroke` accepts "<width>px <#hex>", "<#hex>" (auto width) or "<width>" (black).
export function parseStroke(raw) {
  const parts = String(raw ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let strokeWidth = null;
  let stroke = null;
  for (const p of parts) {
    const w = /^(\d+(?:\.\d+)?)(px)?$/.exec(p);
    if (w && strokeWidth == null) strokeWidth = Number(w[1]);
    else if (/^#[0-9a-f]{3,8}$/i.test(p) && stroke == null) stroke = p;
    else
      throw new Error(`--stroke must be "<width>px <#hex>", "<#hex>" or "<width>"; got "${raw}"`);
  }
  if (strokeWidth == null && stroke == null) throw new Error(`--stroke is empty`);
  return { strokeWidth, stroke: stroke ?? DEFAULT_STROKE_COLOR };
}

// A shell cannot easily pass a real newline, so a literal "\n" in --text is a line break too.
export function captionText(raw) {
  return raw == null ? raw : String(raw).replace(/\\n/g, "\n");
}

export function captionLines(text) {
  return String(text ?? "").split(/\r?\n/);
}
