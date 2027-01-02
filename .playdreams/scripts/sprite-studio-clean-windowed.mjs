// Clean a decoded clip in bounded-memory WINDOWS, byte-identical to a whole-clip
// processFrames + writeSequence pass. A long clip is never decoded in full: the
// letterbox crop is measured once across the whole clip by streaming a decode
// pass (one frame live at a time), then frames are decoded, cleaned and written
// window by window so peak memory is one window, not the clip.
//
// Byte-identity is structural, not re-derived: the crop is the UNION of the same
// per-frame boxes letterboxCropBox([f]) yields (union is order-independent), and
// each frame runs through the SAME cleanFrame the whole-clip pass calls. It does
// NOT support pingpong (a reorder needs the whole sequence) — the importer never
// pingpongs, and processFrames still owns that path.
import { letterboxCropBox } from "./jen-frames-matte.mjs";
import { cleanFrame, clearSequence, writeFrameAt } from "./jen-video-to-frames.mjs";

export const DEFAULT_WINDOW = 16;

function unionBox(a, b) {
  if (!b) return a;
  if (!a) return { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY };
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

// The clip-wide crop box, streamed: decode one frame, fold its box, release it.
// Peak concurrent decoded frames here is ONE. The union equals
// letterboxCropBox(allFrames) exactly, so the crop the clean pass applies is
// identical to a whole-clip pass.
export function measureCrop(paths, { decode, release = () => {} }) {
  let box = null;
  for (const p of paths) {
    const f = decode(p);
    box = unionBox(box, letterboxCropBox([f]));
    release(f);
  }
  return box;
}

// Clean `paths` (decoded via `decode`) into `outDir` in windows of `window`
// frames. `onProgress({ raw, clean, total })` fires after each window; `clean`
// is monotonic and ends exactly at the frame count. `release(frame)` is called
// as each frame is finished so a test can prove peak memory ≤ one window (it is
// a no-op in production, where the window array dropping is enough).
export function cleanWindowed(
  paths,
  {
    decode,
    release = () => {},
    outDir,
    options = {},
    window = DEFAULT_WINDOW,
    onProgress = () => {},
    assertDest,
  },
) {
  const total = paths.length;
  const crop = options.autocrop === false ? null : measureCrop(paths, { decode, release });
  clearSequence(outDir, total); // keep the sidecars (UIDs) of frames about to be rewritten (I224)
  let clean = 0;
  for (let start = 0; start < total; start += window) {
    const frames = paths.slice(start, start + window).map(decode);
    for (let i = 0; i < frames.length; i++) {
      // `assertDest` (a store caller's containment check) is forwarded to the write so every
      // generated frame destination is proven inside the tree, symmetric with the decode side.
      writeFrameAt(outDir, start + i, cleanFrame(frames[i], crop, options), assertDest);
      release(frames[i]);
      frames[i] = null;
    }
    clean = start + frames.length;
    onProgress({ raw: total, clean, total });
  }
  return { cleanCount: clean, total };
}
