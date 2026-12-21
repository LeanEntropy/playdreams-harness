// An image EDIT is asked to change part of a base image, not to repaint it. When the output comes
// back on a canvas of a different SHAPE (a 1672x941 base returned as 1448x1086: 16:9 -> 4:3, or an
// uneven x/y scale), the model redrew the subject rather than edited it. Pure: header bytes in, a
// finding or null out. An unreadable header makes no claim.
//
// THE CONTRACT IS ASPECT-ONLY, deliberately. A uniform rescale (32x18 -> 64x36) keeps every point
// of the subject where it was relative to the frame, so it is not a redraw signal and is ACCEPTED;
// the gpt-image models only return a few fixed sizes, so a size-equality rule would reject nearly
// every edit for something the caller can resample. Only a change of SHAPE is flagged.
export const ASPECT_ONLY = true;

// Aspect ratios further apart than this (relative) are a different canvas, not rounding.
export const ASPECT_TOLERANCE = 0.02;

// { width, height } from a PNG or JPEG header, or null when neither can be read.
export function headerSize(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf ?? []);
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString("latin1", 12, 16) === "IHDR")
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = b[i + 1];
      // SOF0..SOF15 carry the frame size, except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

// null when the canvases agree (or either cannot be read); else the finding.
export function canvasMismatch(baseBytes, outputBytes) {
  const base = headerSize(baseBytes);
  const output = headerSize(outputBytes);
  if (!base?.width || !base?.height || !output?.width || !output?.height) return null;
  const a = base.width / base.height;
  const b = output.width / output.height;
  if (Math.abs(a - b) / a <= ASPECT_TOLERANCE) return null;
  return {
    base,
    output,
    reason: `output canvas ${output.width}x${output.height} (aspect ${b.toFixed(3)}) does not match the base ${base.width}x${base.height} (aspect ${a.toFixed(3)}) — the edit redrew the subject (an aspect-only check: a uniform rescale is accepted)`,
  };
}
