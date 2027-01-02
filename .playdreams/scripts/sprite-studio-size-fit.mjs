// "Same as original": an edit of a stored image comes back at the source's exact dimensions. The
// model generates at one of its PRICED sizes (the source's own size when it is one, else the size
// with the closest aspect ratio), the quote prices that generated size, and the stored result is
// scaled to cover the source's dimensions and centre-cropped to them, locally and for free.
import { retiredReason } from "./image-model-profiles.mjs";
import { pricedModels } from "./sprite-studio-backends.mjs";
import { readImage } from "./sprite-studio-collection.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

export const ORIGINAL_SIZE = "original";

const dims = (size) => size.split("x").map(Number);

// Between two sizes of the same aspect ratio (a model offered at 1K and 2K), the smallest one that
// covers the source wins, so a 1000x1000 edit is not billed at 2K; when none covers, the largest.
function betterTie([sw, sh], [bw, bh], w, h) {
  const covers = (x, y) => x >= w && y >= h;
  if (covers(sw, sh) !== covers(bw, bh)) return covers(sw, sh);
  return covers(sw, sh) ? sw * sh < bw * bh : sw * sh > bw * bh;
}

/** The priced size to generate for a w x h source: exact when offered, else closest aspect ratio. */
export function fitSize(sizes, w, h) {
  if (sizes.includes(`${w}x${h}`)) return { size: `${w}x${h}`, exact: true };
  const want = Math.log(w / h);
  let best = sizes[0];
  for (const s of sizes) {
    const [sw, sh] = dims(s);
    const [bw, bh] = dims(best);
    const d = Math.abs(Math.log(sw / sh) - want);
    const bd = Math.abs(Math.log(bw / bh) - want);
    if (d < bd || (d === bd && betterTie([sw, sh], [bw, bh], w, h))) best = s;
  }
  return { size: best, exact: false };
}

/**
 * Resolve a body whose size is "original" against its fromImageId source and the model's priced
 * sizes. Returns the body with a real size, plus `fit` = { sourceSize, generatedSize, targetSize }
 * (targetSize null when the model generates the source's size itself). A body with any other size
 * passes through untouched with fit null. `forEstimate` drops fromImageId, which only the generate
 * body carries.
 */
export function resolveOriginalSize(raw, { root, cfg }, { forEstimate = false } = {}) {
  if (raw?.size !== ORIGINAL_SIZE) return { body: raw, fit: null };
  if (typeof raw.fromImageId !== "string")
    throw new StoreError(
      "BAD_FIELD",
      'size "original" needs the fromImageId of the image it edits',
    );
  const src = readImage(root, raw.fromImageId);
  const backend = raw.backend ?? "openai";
  const offered = pricedModels(cfg).filter((m) => m.backend === backend);
  const model =
    offered.find((m) => m.id === raw.model) ??
    (raw.model === undefined ? (offered.find((m) => m.isDefault) ?? offered[0]) : undefined);
  const retired = !model && backend === "openai" ? retiredReason(raw.model) : null;
  if (retired) throw new StoreError("BAD_FIELD", retired);
  if (!model)
    throw new StoreError(
      "UNPRICED_MODEL",
      `${raw.model ?? backend} has no priced size to generate`,
    );
  const { size, exact } = fitSize(model.sizes, src.w, src.h);
  const { fromImageId, ...rest } = raw;
  return {
    body: { ...(forEstimate ? rest : raw), size },
    fit: {
      sourceSize: `${src.w}x${src.h}`,
      generatedSize: size,
      targetSize: exact ? null : { w: src.w, h: src.h },
    },
  };
}

/**
 * Scale RGBA to cover W x H (aspect kept), then centre-crop to exactly W x H. Area-averaged and
 * premultiplied, so a transparent pixel's colour never bleeds into the edge of the subject.
 */
export function coverCrop({ width: w, height: h, data }, W, H) {
  const scale = Math.max(W / w, H / h);
  const sw = w * scale;
  const sh = h * scale;
  const ox = (sw - W) / 2;
  const oy = (sh - H) / 2;
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const y0 = (y + oy) / scale;
    const y1 = (y + 1 + oy) / scale;
    for (let x = 0; x < W; x++) {
      const x0 = (x + ox) / scale;
      const x1 = (x + 1 + ox) / scale;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let py = Math.floor(y0); py < Math.max(Math.ceil(y1), Math.floor(y0) + 1); py++)
        for (let px = Math.floor(x0); px < Math.max(Math.ceil(x1), Math.floor(x0) + 1); px++) {
          const o = (Math.min(h - 1, Math.max(0, py)) * w + Math.min(w - 1, Math.max(0, px))) * 4;
          const al = data[o + 3];
          r += data[o] * al;
          g += data[o + 1] * al;
          b += data[o + 2] * al;
          a += al;
          n++;
        }
      const o = (y * W + x) * 4;
      out[o] = a ? Math.round(r / a) : 0;
      out[o + 1] = a ? Math.round(g / a) : 0;
      out[o + 2] = a ? Math.round(b / a) : 0;
      out[o + 3] = Math.round(a / n);
    }
  }
  return { width: W, height: H, data: out };
}
