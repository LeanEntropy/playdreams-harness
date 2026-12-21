// defringe — the ONE edge-band finish shared by the flat-key keyer (jen-remove-bg.mjs) and the
// video frame cleaner (jen-video-to-frames.mjs). Pure functions over flat RGBA buffers.
//
// A key cut leaves two kinds of rim the eye reads as a halo:
//   • a KEY-CAST rim — the anti-aliased blend of art and key colour (pink on a magenta key) that the
//     key's tolerance let through. Fixed by DESPILL: the key's identity channels lose their excess
//     over the guard channels, so the pixel falls back toward its own hue. Alpha is never touched.
//   • a BLACK semi-transparent rim — the residue of a learned matte or a black-premultiplied export.
//     Fixed by RECOLOUR: the pixel takes the average colour of the light opaque art beside it and
//     keeps its soft alpha. When the opaque pixels beside it are mostly dark, it is the anti-aliased
//     edge of a black outline — art — and is left alone.
//
// Where it acts: the EDGE BAND (within `band` px of a transparent pixel, Chebyshev), with the canvas
// border PADDED as transparent — a subject cropped by the canvas has a fringe there too and nothing
// transparent beside it. Soft glows (any alpha < 255, band or not) are despilled as well.
//
// What it never touches: IN-RANGE ART COLOURS. Colours sampled from the opaque art outside the band
// (plus any `artColors` the caller passes) are exempt from despill, so a translucent pink lotus whose
// petals share its opaque core's pink keeps its hue. Nor UNCORROBORATED cast: despill only acts in
// a connected region that holds opaque non-key art, so isolated translucent pink art (no core, no
// art it could be the fringe of) keeps its hue too. A clean cut is a byte-for-byte no-op.

export const MAGENTA = { r: 255, g: 0, b: 255 };
export const DEFAULTS = { band: 2, darkMax: 48, castThreshold: 24, artColors: [] };

// The key's channels sorted into the ones it is HIGH in (its identity — magenta is high R,B) and the
// GUARD channels it is low in (magenta's G).
function keyChannels(key) {
  const v = [key.r, key.g, key.b];
  const mean = (v[0] + v[1] + v[2]) / 3;
  const high = [];
  const guard = [];
  for (let c = 0; c < 3; c++) (v[c] > mean ? high : guard).push(c);
  return { high, guard };
}

function spillOf(px, { high, guard }) {
  if (high.length === 0 || guard.length === 0) return 0; // a grey key has no colour to bleed
  let lo = 255;
  for (const c of high) lo = Math.min(lo, px[c]);
  let hi = 0;
  for (const c of guard) hi = Math.max(hi, px[c]);
  return lo - hi;
}

// How far the key colour's identity channels exceed its guard channels at (r,g,b). > 0 = cast.
export function keySpill(r, g, b, key) {
  return spillOf([r, g, b], keyChannels(key));
}

// 1 for every pixel within `band` px (Chebyshev) of a transparent pixel or of the canvas border.
// Separable: a horizontal then a vertical window-any pass, O(n * band).
export function edgeBand(rgba, width, height, band) {
  const n = width * height;
  const h = new Uint8Array(n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let hit = x - band < 0 || x + band >= width ? 1 : 0;
      for (let dx = -band; !hit && dx <= band; dx++)
        if (rgba[(y * width + x + dx) * 4 + 3] === 0) hit = 1;
      h[y * width + x] = hit;
    }
  const out = new Uint8Array(n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let hit = y - band < 0 || y + band >= height ? 1 : 0;
      for (let dy = -band; !hit && dy <= band; dy++) if (h[(y + dy) * width + x]) hit = 1;
      out[y * width + x] = hit;
    }
  return out;
}

// Art colours as 16-level buckets per channel (4096). A colour is "in range" when its bucket or a
// neighbouring one (±1 per channel, so roughly ±16..31 per channel) holds art.
const bucket = (r, g, b) => ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
function hexRgb(hex) {
  const h = String(hex).replace(/^#/, "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function artBuckets(rgba, band, artColors) {
  const art = new Uint8Array(4096);
  for (let p = 0; p < band.length; p++) {
    const i = p * 4;
    if (rgba[i + 3] === 255 && !band[p]) art[bucket(rgba[i], rgba[i + 1], rgba[i + 2])] = 1;
  }
  for (const c of artColors) {
    const [r, g, b] = typeof c === "string" ? hexRgb(c) : [c.r, c.g, c.b];
    art[bucket(r, g, b)] = 1;
  }
  return art;
}

function inRange(art, r, g, b) {
  const R = r >> 4;
  const G = g >> 4;
  const B = b >> 4;
  for (let dr = -1; dr <= 1; dr++)
    for (let dg = -1; dg <= 1; dg++)
      for (let db = -1; db <= 1; db++) {
        const rr = R + dr;
        const gg = G + dg;
        const bb = B + db;
        if (rr < 0 || gg < 0 || bb < 0 || rr > 15 || gg > 15 || bb > 15) continue;
        if (art[(rr << 8) | (gg << 4) | bb]) return true;
      }
  return false;
}

const isDark = (r, g, b, darkMax) => Math.max(r, g, b) <= darkMax;

// CORROBORATION for despill: 1 for every visible pixel whose 8-connected visible region holds OPAQUE
// non-key art (spill <= castThreshold). A key-cast pixel there is the fringe or glow of that art; a
// region made only of key-coloured pixels (isolated translucent pink art) is the art itself.
function anchoredRegions(rgba, width, height, ch, castThreshold) {
  const n = width * height;
  const out = new Uint8Array(n);
  const seen = new Uint8Array(n);
  const stack = [];
  const region = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || rgba[s * 4 + 3] === 0) continue;
    let anchored = false;
    seen[s] = 1;
    stack.push(s);
    region.length = 0;
    while (stack.length) {
      const p = stack.pop();
      region.push(p);
      const i = p * 4;
      if (rgba[i + 3] === 255 && spillOf([rgba[i], rgba[i + 1], rgba[i + 2]], ch) <= castThreshold)
        anchored = true;
      const x = p % width;
      const y = (p - x) / width;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++)
        for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx++) {
          const q = yy * width + xx;
          if (!seen[q] && rgba[q * 4 + 3] !== 0) {
            seen[q] = 1;
            stack.push(q);
          }
        }
    }
    if (anchored) for (const p of region) out[p] = 1;
  }
  return out;
}

// The light opaque art beside a dark soft rim pixel, averaged — or null when there is none, or when
// the opaque neighbours are mostly dark (the anti-aliased edge of a black outline: art).
function lightNeighbourColour(rgba, width, height, x, y, radius, darkMax) {
  let light = 0;
  let dark = 0;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let yy = Math.max(0, y - radius); yy <= Math.min(height - 1, y + radius); yy++)
    for (let xx = Math.max(0, x - radius); xx <= Math.min(width - 1, x + radius); xx++) {
      const i = (yy * width + xx) * 4;
      if (rgba[i + 3] !== 255) continue;
      if (isDark(rgba[i], rgba[i + 1], rgba[i + 2], darkMax)) dark++;
      else {
        light++;
        sr += rgba[i];
        sg += rgba[i + 1];
        sb += rgba[i + 2];
      }
    }
  if (light === 0 || dark >= light) return null;
  return [Math.round(sr / light), Math.round(sg / light), Math.round(sb / light)];
}

// The finish. `key` is the key colour the cut was made against ({r,g,b}); returns a NEW buffer.
export function defringe(rgba, width, height, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const key = o.key ?? MAGENTA;
  const ch = keyChannels(key);
  const out = Buffer.from(rgba);
  const band = edgeBand(rgba, width, height, o.band);
  const art = artBuckets(rgba, band, o.artColors);
  const anchored = anchoredRegions(rgba, width, height, ch, o.castThreshold);
  const px = [0, 0, 0];
  for (let p = 0; p < band.length; p++) {
    const i = p * 4;
    const a = rgba[i + 3];
    if (a === 0 || (a === 255 && !band[p])) continue;
    px[0] = rgba[i];
    px[1] = rgba[i + 1];
    px[2] = rgba[i + 2];
    if (band[p] && a < 255 && isDark(px[0], px[1], px[2], o.darkMax)) {
      const x = p % width;
      const c = lightNeighbourColour(
        rgba,
        width,
        height,
        x,
        (p - x) / width,
        o.band + 1,
        o.darkMax,
      );
      if (!c) continue; // a black outline's own anti-aliasing — art
      px[0] = c[0];
      px[1] = c[1];
      px[2] = c[2];
    }
    const spill = spillOf(px, ch);
    if (spill > 0 && anchored[p] && !inRange(art, px[0], px[1], px[2]))
      for (const c of ch.high) px[c] -= spill;
    out[i] = px[0];
    out[i + 1] = px[1];
    out[i + 2] = px[2];
  }
  return out;
}

// QA measure: of the OUTLINE pixels (alpha > 0 within 1 px of transparency or the canvas border),
// how many still carry key spill above `threshold`.
export function castFraction(rgba, width, height, { key = MAGENTA, threshold } = {}) {
  const t = threshold ?? DEFAULTS.castThreshold;
  const ch = keyChannels(key);
  const band = edgeBand(rgba, width, height, 1);
  let outline = 0;
  let cast = 0;
  for (let p = 0; p < band.length; p++) {
    const i = p * 4;
    if (rgba[i + 3] === 0 || !band[p]) continue;
    outline++;
    if (spillOf([rgba[i], rgba[i + 1], rgba[i + 2]], ch) > t) cast++;
  }
  return { outline, cast, fraction: outline ? cast / outline : 0 };
}
