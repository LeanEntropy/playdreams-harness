// Border-connected keying: remove the key colour only where it is the BACKGROUND, i.e. connected
// to the frame edge, so key-coloured pixels enclosed by the art (a logo's interior, an eye, a gap
// between letters) survive. The component logic is shared with jen-frames-matte.mjs keepAll(),
// which floods border-connected near-black the same way.
//
// keyFromBorder() refuses (throws BorderKeyError) when the border is not mostly the key colour:
// that image was not painted on a flat key, and a global key would eat the art instead.

export class BorderKeyError extends Error {}

// 4-connected connected-component labeling over a boolean mask (Uint8Array of 0/1). Returns
// { labels: Int32Array (0 = background), count, sizes } where sizes[k-1] is the pixel count of
// label k. Iterative (an explicit stack), so a full-frame blob can never blow the call stack.
export function labelComponents(mask, width, height) {
  const labels = new Int32Array(width * height);
  const sizes = [];
  const stack = new Int32Array(width * height);
  let count = 0;
  for (let seed = 0; seed < labels.length; seed++) {
    if (!mask[seed] || labels[seed] !== 0) continue;
    count += 1;
    let size = 0;
    let top = 0;
    stack[top++] = seed;
    labels[seed] = count;
    const push = (q) => {
      if (mask[q] && labels[q] === 0) {
        labels[q] = count;
        stack[top++] = q;
      }
    };
    while (top > 0) {
      const p = stack[--top];
      size += 1;
      const x = p % width;
      const y = (p - x) / width;
      if (x > 0) push(p - 1);
      if (x < width - 1) push(p + 1);
      if (y > 0) push(p - width);
      if (y < height - 1) push(p + width);
    }
    sizes.push(size);
  }
  return { labels, count, sizes };
}

/** The label ids of every component that touches the frame edge (0 excluded). */
function borderLabels(labels, width, height) {
  const border = new Set();
  for (let x = 0; x < width; x++) {
    border.add(labels[x]);
    border.add(labels[(height - 1) * width + x]);
  }
  for (let y = 0; y < height; y++) {
    border.add(labels[y * width]);
    border.add(labels[y * width + width - 1]);
  }
  border.delete(0);
  return border;
}

/** 1 where `mask` belongs to a component touching the frame edge, else 0. */
export function borderConnected(mask, width, height) {
  const { labels } = labelComponents(mask, width, height);
  const border = borderLabels(labels, width, height);
  const out = new Uint8Array(width * height);
  for (let p = 0; p < labels.length; p++) if (border.has(labels[p])) out[p] = 1;
  return out;
}

/** Share of the frame-edge pixels that are set in `mask` (0..1). */
export function borderShare(mask, width, height) {
  let on = 0;
  let n = 0;
  const at = (x, y) => {
    n++;
    on += mask[y * width + x] ? 1 : 0;
  };
  for (let x = 0; x < width; x++) {
    at(x, 0);
    if (height > 1) at(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    at(0, y);
    if (width > 1) at(width - 1, y);
  }
  return n ? on / n : 0;
}

/** 1 where the pixel is fully transparent (alpha 0). */
export function clearMask(rgba, width, height) {
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p++) mask[p] = rgba[p * 4 + 3] === 0 ? 1 : 0;
  return mask;
}

/** The default speck threshold for a width x height image: 0.005% of its pixels, at least 4. */
export const autoSpeck = (width, height) => Math.max(4, Math.round(width * height * 0.00005));

/** Pixels within `tolerance` (RGB distance) of `key` and not already transparent. */
export function keyMask(rgba, width, height, key, tolerance) {
  const mask = new Uint8Array(width * height);
  for (let p = 0; p < mask.length; p++) {
    const i = p * 4;
    const dr = rgba[i] - key.r;
    const dg = rgba[i + 1] - key.g;
    const db = rgba[i + 2] - key.b;
    mask[p] = rgba[i + 3] > 0 && Math.sqrt(dr * dr + dg * dg + db * db) <= tolerance ? 1 : 0;
  }
  return mask;
}

/**
 * Key out the border-connected key colour. Returns { data, share, cleared, holes, specks }.
 * o = { tolerance = 40, minBorderShare = 0.6, holes = 0 (also clear ENCLOSED key regions of at
 *       least this many px; 0 = keep every enclosed region), speck = auto (opaque islands smaller
 *       than this many px are dropped; 0 = keep all; auto = autoSpeck) }
 * Refuses an image that is fully transparent, or whose border is already transparent.
 */
export function keyFromBorder(rgba, width, height, key, o = {}) {
  const { tolerance = 40, minBorderShare = 0.6, holes = 0 } = o;
  const speck = o.speck ?? autoSpeck(width, height);
  const clear = clearMask(rgba, width, height);
  if (clear.every(Boolean))
    throw new BorderKeyError("the image is fully transparent: there is nothing to key.");
  const clearShare = borderShare(clear, width, height);
  if (clearShare >= minBorderShare)
    throw new BorderKeyError(
      `${(clearShare * 100).toFixed(0)}% of the border is already transparent: this image already has ` +
        "alpha, so there is no key background to remove. Use it as it is (or only crop it).",
    );
  const mask = keyMask(rgba, width, height, key, tolerance);
  const share = borderShare(mask, width, height);
  if (share < minBorderShare)
    throw new BorderKeyError(
      `only ${(share * 100).toFixed(0)}% of the border is the key colour (need ${(minBorderShare * 100).toFixed(0)}%): ` +
        "this image was not painted on a flat key background, or the art runs off the edge. " +
        "Check the key colour, lower --min-border, or key it without --from-border.",
    );
  const { labels, sizes } = labelComponents(mask, width, height);
  const border = borderLabels(labels, width, height);
  const out = Buffer.from(rgba);
  let cleared = 0;
  let holeCount = 0;
  const holeLabels = new Set();
  if (holes > 0)
    sizes.forEach((n, k) => {
      if (!border.has(k + 1) && n >= holes) holeLabels.add(k + 1);
    });
  holeCount = holeLabels.size;
  for (let p = 0; p < labels.length; p++)
    if (border.has(labels[p]) || holeLabels.has(labels[p])) {
      out[p * 4 + 3] = 0;
      cleared++;
    }
  let specks = 0;
  if (speck > 0) {
    const opaque = new Uint8Array(width * height);
    for (let p = 0; p < opaque.length; p++) opaque[p] = out[p * 4 + 3] > 0 ? 1 : 0;
    const islands = labelComponents(opaque, width, height);
    for (let p = 0; p < islands.labels.length; p++) {
      const k = islands.labels[p];
      if (k && islands.sizes[k - 1] < speck) {
        out[p * 4 + 3] = 0;
        specks++;
      }
    }
  }
  return { data: out, share, cleared, holes: holeCount, specks, speck };
}
