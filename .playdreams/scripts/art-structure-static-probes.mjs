// The probes of art-structure-run.mjs that read regions the game does not animate.
import { cropRgb, stackStats } from "./art-decompose.mjs";
import { decomposePieces, temporalPlate } from "./art-entities.mjs";

// PROBE 4 — a static plate vs what moves on top of it. Used for the bottom bar
// (button art is static; its count badge is not) and for the backdrop.
export function probeStaticVsMoving(frames, box, { noiseFloor = 0 } = {}) {
  const crops = frames.map(({ frame }) => cropRgb(frame, box));
  const stack = stackStats(crops, box.w, box.h);
  const pieces = decomposePieces(stack, { noiseFloor, minVariantFraction: 0.004 });
  const plate = temporalPlate(
    frames.map((f) => f.frame),
    box,
  );
  return { box, stack, pieces, plate };
}

// The measured noise floor of the capture: the spread of a region the game never
// touches. Everything below it is compression, not art.
export function probeNoiseFloor(frames, box) {
  const crops = frames.map(({ frame }) => cropRgb(frame, box));
  const { spread } = stackStats(crops, box.w, box.h);
  const sorted = Array.from(spread).sort((a, b) => a - b);
  return {
    box,
    p50: sorted[sorted.length >> 1],
    p90: sorted[Math.floor(sorted.length * 0.9)],
    p99: sorted[Math.floor(sorted.length * 0.99)],
  };
}
