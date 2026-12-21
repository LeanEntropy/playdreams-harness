// Alpha-aware resampling and compositing on decoded RGBA images ({ width, height, data }), for
// review sheets that must show a candidate OVER a background rather than flattened onto one.
// Downscaling is an area average in premultiplied alpha (no dark fringe from transparent pixels);
// upscaling is nearest-neighbour (a pixel-art candidate stays crisp, nothing invented).

/** `img` resampled to exactly w x h. */
export function resample(img, w, h) {
  const out = { width: w, height: h, data: new Uint8Array(w * h * 4) };
  const fx = img.width / w;
  const fy = img.height / h;
  for (let oy = 0; oy < h; oy++) {
    const y0 = Math.min(img.height - 1, Math.floor(oy * fy));
    const y1 = Math.max(y0 + 1, Math.min(img.height, Math.floor((oy + 1) * fy)));
    for (let ox = 0; ox < w; ox++) {
      const x0 = Math.min(img.width - 1, Math.floor(ox * fx));
      const x1 = Math.max(x0 + 1, Math.min(img.width, Math.floor((ox + 1) * fx)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * img.width + x) * 4;
          const al = img.data[i + 3];
          r += img.data[i] * al;
          g += img.data[i + 1] * al;
          b += img.data[i + 2] * al;
          a += al;
        }
      const n = (y1 - y0) * (x1 - x0);
      const o = (oy * w + ox) * 4;
      if (a > 0) out.data.set([r / a, g / a, b / a].map(Math.round), o);
      out.data[o + 3] = Math.round(a / n);
    }
  }
  return out;
}

/** The w x h that fits `img` inside a box x box square, aspect kept (each side at least 1). */
export function fitBox(img, box) {
  const s = box / Math.max(img.width, img.height);
  return {
    w: Math.max(1, Math.round(img.width * s)),
    h: Math.max(1, Math.round(img.height * s)),
  };
}

/** `img` cropped to the w:h aspect around its centre, then resampled to w x h (CSS "cover"). */
export function cover(img, w, h) {
  const s = Math.max(w / img.width, h / img.height);
  const cw = Math.min(img.width, Math.round(w / s));
  const ch = Math.min(img.height, Math.round(h / s));
  const sx = Math.floor((img.width - cw) / 2);
  const sy = Math.floor((img.height - ch) / 2);
  const crop = { width: cw, height: ch, data: new Uint8Array(cw * ch * 4) };
  for (let y = 0; y < ch; y++)
    crop.data.set(
      img.data.subarray(((sy + y) * img.width + sx) * 4, ((sy + y) * img.width + sx + cw) * 4),
      y * cw * 4,
    );
  return resample(crop, w, h);
}

/** Source-over: `src` drawn onto opaque canvas `dst` at (dx, dy), straight alpha. */
export function over(dst, src, dx, dy) {
  for (let y = 0; y < src.height; y++) {
    const ty = dy + y;
    if (ty < 0 || ty >= dst.height) continue;
    for (let x = 0; x < src.width; x++) {
      const tx = dx + x;
      if (tx < 0 || tx >= dst.width) continue;
      const s = (y * src.width + x) * 4;
      const d = (ty * dst.width + tx) * 4;
      const a = src.data[s + 3] / 255;
      for (let c = 0; c < 3; c++)
        dst.data[d + c] = Math.round(src.data[s + c] * a + dst.data[d + c] * (1 - a));
      dst.data[d + 3] = 255;
    }
  }
}
