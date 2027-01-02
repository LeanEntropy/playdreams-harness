// Trim a keyed icon to its ink — the last step of art-icon-cut.mjs.
/** Crop to the glyph's own extent, so each icon file is its own size rather than a fixed box. */
export function trimToInk(png) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < png.height; y++)
    for (let x = 0; x < png.width; x++)
      if (png.data[(y * png.width + x) * 4 + 3] > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) throw new Error("nothing to trim to — the image is empty");
  const w = x1 - x0 + 1,
    h = y1 - y0 + 1;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const s = ((y0 + y) * png.width + x0 + x) * 4,
        d = (y * w + x) * 4;
      data.set(png.data.subarray(s, s + 4), d);
    }
  return { width: w, height: h, data, trimmedFrom: { x: x0, y: y0 } };
}

/**
 * Normalise an ALREADY-KEYED icon to its own ink, without re-keying it.
 *
 * The icon is drawn centred on its disc, and a TextureRect centres the FILE — so any transparent
 * padding that is not symmetric moves the glyph off the disc's centre by half the asymmetry.
 * Measured on the three icons this build shipped before: the chevron's ink centroid sat 4.6 px
 * above its file's centre in a 46 px file, which is 10% of the disc. Trimming makes the file the
 * glyph, so "centre the file" and "centre the glyph" become the same instruction.
 */
export function normaliseToInk(png) {
  return trimToInk({ width: png.width, height: png.height, data: Uint8Array.from(png.data) });
}
