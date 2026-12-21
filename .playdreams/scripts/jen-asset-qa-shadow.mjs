// jen-asset-qa-shadow — painted-shadow census (I001): find a low-alpha, dark, ground-hugging band
// painted under a sprite's opaque core. Such a band inflates the bbox (feet anchored too low, a
// double shadow once the engine adds its own), so the census reports the opaque box both WITH and
// WITHOUT the band plus the foot (the core's bottom row) — callers anchor on the core. Soft dark
// pixels are grouped into 8-connected components and only the component(s) touching or adjacent to
// the foot form the band, so disjoint dark decorations never merge into a fake shadow.
//   status "shadow" | "clean" | "unverifiable" (malformed input, fully transparent, no opaque core —
//   a sprite that is all soft alpha has no core to anchor to — or a core too flat to judge a band
//   against, so neither is ever reported clean).
// Pure; no fs.

// Heuristics, not measured from a sprite corpus — tune here if a real asset misfires.
export const CORE_ALPHA = 200; // alpha >= this is the opaque core
export const SHADOW_ALPHA_MIN = 16; // a shadow pixel is soft: alpha in [MIN, CORE_ALPHA)
export const SHADOW_LUM_MAX = 80; // ...and dark: Rec.601 luminance <= this (0..255)
export const BAND_OVERLAP_ROWS = 3; // the band may start this many rows above the foot row
export const BAND_MIN_BELOW_ROWS = 2; // ...and must reach >= this many rows below it (a 1-row
//                                       anti-aliased edge is not a shadow)
export const BAND_MIN_WIDTH_OF_FOOT = 0.75; // band width >= this fraction of the foot width
export const BAND_MAX_HEIGHT_OF_CORE = 0.35; // band height <= this fraction of the core height (flat)
export const BAND_MIN_FILL = 0.25; // shadow pixels / band box area (not a scatter of soft pixels)
export const CORE_MIN_ROWS = 4; // a shorter core makes the band height cap meaningless: unverifiable

const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const unverifiable = (reason) => ({ status: "unverifiable", reason });

function grow(box, x, y) {
  if (!box) return { minX: x, minY: y, maxX: x, maxY: y };
  box.minX = Math.min(box.minX, x);
  box.minY = Math.min(box.minY, y);
  box.maxX = Math.max(box.maxX, x);
  box.maxY = Math.max(box.maxY, y);
  return box;
}

const isShadowPx = (data, i) =>
  data[i + 3] >= SHADOW_ALPHA_MIN &&
  data[i + 3] < CORE_ALPHA &&
  lum(data[i], data[i + 1], data[i + 2]) <= SHADOW_LUM_MAX;

// True when (x, y) touches a foot pixel (8-neighbourhood, the pixel itself included).
function isFoot(data, w, footY, x, y) {
  if (Math.abs(y - footY) > 1) return false;
  for (let dx = -1; dx <= 1; dx++) {
    const fx = x + dx;
    if (fx >= 0 && fx < w && data[(footY * w + fx) * 4 + 3] >= CORE_ALPHA) return true;
  }
  return false;
}

// 8-connected components of shadow pixels from the band rows down; the union of the components
// with a pixel touching the foot is the band. Returns { band: box | null, pixels }.
function footBand(data, w, h, footY, touchesFoot) {
  const y0 = Math.max(0, footY - BAND_OVERLAP_ROWS);
  const seen = new Uint8Array(w * h);
  let band = null;
  let pixels = 0;
  for (let sy = y0; sy < h; sy++)
    for (let sx = 0; sx < w; sx++) {
      const s0 = sy * w + sx;
      if (seen[s0] || !isShadowPx(data, s0 * 4)) continue;
      seen[s0] = 1;
      const stack = [s0];
      const comp = [];
      let adjacent = false;
      while (stack.length) {
        const p = stack.pop();
        const x = p % w;
        const y = (p - x) / w;
        comp.push(p);
        if (!adjacent && touchesFoot(x, y)) adjacent = true;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || nx >= w || ny < y0 || ny >= h) continue;
            const q = ny * w + nx;
            if (seen[q] || !isShadowPx(data, q * 4)) continue;
            seen[q] = 1;
            stack.push(q);
          }
      }
      if (!adjacent) continue;
      for (const p of comp) band = grow(band, p % w, Math.floor(p / w));
      pixels += comp.length;
    }
  return { band, pixels };
}

export function shadowCensus(img) {
  const { width: w, height: h, data } = img ?? {};
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || data?.length !== w * h * 4)
    return unverifiable("not an RGBA image");
  let core = null;
  let visible = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const a = data[(y * w + x) * 4 + 3];
      if (a) visible++;
      if (a >= CORE_ALPHA) core = grow(core, x, y);
    }
  if (!visible) return unverifiable("the image is fully transparent");
  if (!core) return unverifiable(`no opaque core (no pixel with alpha >= ${CORE_ALPHA})`);
  const footY = core.maxY;
  let foot = null;
  for (let x = 0; x < w; x++)
    if (data[(footY * w + x) * 4 + 3] >= CORE_ALPHA) foot = grow(foot, x, footY);
  const footOut = { minX: foot.minX, maxX: foot.maxX, y: footY, width: foot.maxX - foot.minX + 1 };
  const coreRows = core.maxY - core.minY + 1;
  if (coreRows < CORE_MIN_ROWS)
    return unverifiable(
      `the opaque core is ${coreRows} row(s) tall (< ${CORE_MIN_ROWS}): too flat to judge a band`,
    );
  const { band, pixels } = footBand(data, w, h, footY, (x, y) => isFoot(data, w, footY, x, y));
  const coreBox = { ...core };
  const clean = {
    status: "clean",
    foot: footOut,
    band: null,
    boxWithoutBand: coreBox,
    boxWithBand: { ...core },
  };
  if (!band) return clean;
  const bw = band.maxX - band.minX + 1;
  const bh = band.maxY - band.minY + 1;
  const isBand =
    band.maxY - footY >= BAND_MIN_BELOW_ROWS &&
    bw >= BAND_MIN_WIDTH_OF_FOOT * footOut.width &&
    bh <= BAND_MAX_HEIGHT_OF_CORE * coreRows &&
    band.minX <= foot.maxX &&
    band.maxX >= foot.minX &&
    pixels / (bw * bh) >= BAND_MIN_FILL;
  if (!isBand) return clean;
  const withBand = grow(grow({ ...core }, band.minX, band.minY), band.maxX, band.maxY);
  return {
    status: "shadow",
    foot: footOut,
    band: { ...band, width: bw, height: bh, pixels },
    boxWithoutBand: coreBox,
    boxWithBand: withBand,
  };
}
