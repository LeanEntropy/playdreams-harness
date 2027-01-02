// The per-clip readout boxes and zero glyphs footage-level-anchor.mjs matches against.

// The `Matches` numeral, normalized to the capture. The caption sits above this band; the digits
// are inside it.
export const MATCHES_BOX = { x0: 0.66, x1: 0.86, y0: 0.073, y1: 0.098 };

/** The digit zero, from clip 1 still f_0003 — the anchor frame this check was built on. */
export const ZERO = [
  "0000111000",
  "0011111110",
  "0111111110",
  "1111000111",
  "1111000111",
  "1111000111",
  "1110000111",
  "1110000111",
  "1110000111",
  "1111000111",
  "1111000111",
  "1111000111",
  "0011111110",
  "0001111100",
]
  .join("")
  .split("")
  .map(Number);

/**
 * THE READOUT BOX AND THE GLYPH ARE PER-CLIP, AND THIS IS NOT A DETAIL. The constants above were
 * lifted from clip 1 (576x1280, 20:9). Applied unchanged to clip 2 (720x1280, 16:9) the box lands
 * BELOW the numerals, on the tray's glow stroke, and the check scores that stroke as a digit — a
 * frame whose Matches genuinely reads 0 was refused at 0.517, and a differently-shaped frame could
 * as easily have been ACCEPTED for the same reason. `footage-provenance.md` states the rule this
 * broke: proportional coordinates derived from clip 1 do not map onto clip 2.
 *
 * Correcting only the box is not enough either: with the box right, a true clip-2 zero scores 0.784
 * against the clip-1 glyph — below the 0.85 threshold. So each clip carries its own glyph, lifted
 * from its own anchor frame exactly as clip 1's was, and THE THRESHOLD IS UNCHANGED. Measured
 * separation on clip 2 with its own glyph: true zeros 0.952-1.000 over 12 frames (three of them
 * level starts at f60/f1605/f1620), non-zeros 0.293-0.648 over 10 frames — a gap of 0.304, wider
 * than clip 1's own 0.274. Lowering a threshold to admit a frame would have been the wrong repair.
 */
export const CLIP2_MATCHES_BOX = { x0: 0.66, x1: 0.86, y0: 0.048, y1: 0.072 };
export const CLIP2_ZERO = [
  "0001111100",
  "0001111110",
  "0011111110",
  "0111101111",
  "0111000011",
  "1110000011",
  "1110000011",
  "1110000011",
  "1110000011",
  "1110000011",
  "0111000111",
  "0111101111",
  "0011111110",
  "0001111110",
]
  .join("")
  .split("")
  .map(Number);

export const CALIBRATIONS = {
  clip1: { box: MATCHES_BOX, zero: ZERO, from: "clip 1 still f_0003, 576x1280" },
  clip2: { box: CLIP2_MATCHES_BOX, zero: CLIP2_ZERO, from: "clip 2 frame 90, 720x1280" },
};
