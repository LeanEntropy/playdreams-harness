// Motion crop for motion-verdict (I117). A small figure on a large still frame dilutes the
// whole-frame mean delta below the noise floor, so a moving character reads "static". Scoring
// inside the figure box fixes that: either a caller-given box (--crop x,y,w,h) or the box of every
// pixel that changes anywhere in the burst (--auto-bbox). Pure; no fs.

// "x,y,w,h" -> { x, y, w, h } with non-negative integers and a non-empty area.
export function parseCrop(text) {
  const parts = String(text).split(",").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0))
    throw new Error(`--crop wants x,y,w,h as non-negative integers, got "${text}"`);
  const [x, y, w, h] = parts;
  if (w === 0 || h === 0) throw new Error(`--crop box is empty: "${text}"`);
  return { x, y, w, h };
}

// The bounding box of every pixel whose RGBA differs from frame 0 by more than `noise` on any
// channel in any frame — the region the figure sweeps. null when nothing changed (the caller then
// scores the full frame, which reads "static" as it should).
export function autoBbox(frames, { noise = 8 } = {}) {
  if (frames.length < 2) return null;
  const { width, height } = frames[0];
  const base = frames[0].data;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let k = 1; k < frames.length; k++) {
    const d = frames[k].data;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        if (
          Math.abs(d[o] - base[o]) > noise ||
          Math.abs(d[o + 1] - base[o + 1]) > noise ||
          Math.abs(d[o + 2] - base[o + 2]) > noise ||
          Math.abs(d[o + 3] - base[o + 3]) > noise
        ) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
  }
  if (x1 < 0) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// Crop every frame to `box`, clamped to the frame. Returns new { width, height, data } frames.
export function cropFrames(frames, box) {
  return frames.map((f) => {
    const x = Math.min(box.x, f.width - 1);
    const y = Math.min(box.y, f.height - 1);
    const w = Math.min(box.w, f.width - x);
    const h = Math.min(box.h, f.height - y);
    const data = Buffer.alloc(w * h * 4);
    for (let r = 0; r < h; r++) {
      const src = ((y + r) * f.width + x) * 4;
      Buffer.from(f.data.buffer, f.data.byteOffset, f.data.length).copy(
        data,
        r * w * 4,
        src,
        src + w * 4,
      );
    }
    return { width: w, height: h, data };
  });
}
