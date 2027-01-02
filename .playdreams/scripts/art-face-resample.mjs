// The resize step of art-face-key.mjs.
/** Bilinear resample of RGBA, done PREMULTIPLIED so a transparent pixel's RGB never bleeds in. */
export function resample(png, W, H) {
  const { width: w, height: h, data } = png;
  const out = new Uint8Array(W * H * 4);
  const sx = w / W,
    sy = h / H;
  for (let y = 0; y < H; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy),
      y1 = Math.min(h - 1, y0 + 1),
      ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx),
        x1 = Math.min(w - 1, x0 + 1),
        tx = fx - x0;
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      for (const [px, py, wt] of [
        [x0, y0, (1 - tx) * (1 - ty)],
        [x1, y0, tx * (1 - ty)],
        [x0, y1, (1 - tx) * ty],
        [x1, y1, tx * ty],
      ]) {
        const o = (py * w + px) * 4;
        const al = data[o + 3] / 255;
        r += data[o] * al * wt;
        g += data[o + 1] * al * wt;
        b += data[o + 2] * al * wt;
        a += data[o + 3] * wt;
      }
      const o = (y * W + x) * 4;
      const al = a / 255;
      out[o] = al > 0 ? Math.min(255, Math.round(r / al)) : 0;
      out[o + 1] = al > 0 ? Math.min(255, Math.round(g / al)) : 0;
      out[o + 2] = al > 0 ? Math.min(255, Math.round(b / al)) : 0;
      out[o + 3] = Math.round(a);
    }
  }
  return { width: W, height: H, data: out };
}
