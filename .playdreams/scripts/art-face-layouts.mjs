// The data art-face-draw.mjs draws from: the measured ink colours, and the dots and bamboo
// arrangements with their colours. Drawing code stays in art-face-draw.mjs.
export const INK_NAVY = [42, 68, 106]; // modal ink of rep 25 (三)
export const INK_RED = [216, 56, 40]; // modal ink of rep 3 (中)
export const INK_GREEN = [52, 176, 112]; // modal ink of rep 39 (dots 1)
export const INK_BLUE = [60, 104, 128]; // modal second ring colour of rep 31 (dots 9)
export const INK_ORANGE = [240, 96, 64]; // modal first ring colour of rep 36 (dots 7)
export const INK_BAMBOO = [46, 140, 88]; // the darker green of the tray-census bamboo bars

// --- arrangements -------------------------------------------------------------------------------
// A dots tile is N rings; a bamboo tile is N vertical bars. Layouts marked [observed] reproduce a
// filmed arrangement; the rest follow the stated convention (fill rows top-down, left-to-right,
// centring an odd remainder) and are carried in the manifest as unknown-unfilmed.
export const DOT_LAYOUTS = {
  1: [[0.5, 0.5, 1.9]], //                                        [observed] rep 39: one large ring
  2: [
    [0.5, 0.3],
    [0.5, 0.7],
  ],
  3: [
    [0.28, 0.26],
    [0.5, 0.5],
    [0.72, 0.74],
  ],
  4: [
    [0.32, 0.32],
    [0.68, 0.32],
    [0.32, 0.68],
    [0.68, 0.68],
  ],
  5: [
    [0.3, 0.28],
    [0.7, 0.28],
    [0.5, 0.5],
    [0.3, 0.72],
    [0.7, 0.72],
  ],
  6: [
    [0.33, 0.24],
    [0.67, 0.24],
    [0.33, 0.5],
    [0.67, 0.5],
    [0.33, 0.76],
    [0.67, 0.76],
  ],
  // [observed] rep 36: three along a top diagonal, then a 2x2 below.
  7: [
    [0.27, 0.19],
    [0.5, 0.25],
    [0.73, 0.32],
    [0.34, 0.62],
    [0.66, 0.62],
    [0.34, 0.84],
    [0.66, 0.84],
  ],
  // [observed] tray census cells 0 and 40: two columns of four.
  8: [
    [0.33, 0.19],
    [0.67, 0.19],
    [0.33, 0.4],
    [0.67, 0.4],
    [0.33, 0.61],
    [0.67, 0.61],
    [0.33, 0.82],
    [0.67, 0.82],
  ],
  // [observed] rep 31: a 3x3 grid coloured by column.
  9: [
    [0.24, 0.25],
    [0.5, 0.25],
    [0.76, 0.25],
    [0.24, 0.5],
    [0.5, 0.5],
    [0.76, 0.5],
    [0.24, 0.75],
    [0.5, 0.75],
    [0.76, 0.75],
  ],
};
export const DOT_COLOURS = {
  1: [INK_GREEN],
  9: [
    INK_GREEN,
    INK_BLUE,
    INK_ORANGE,
    INK_GREEN,
    INK_BLUE,
    INK_ORANGE,
    INK_GREEN,
    INK_BLUE,
    INK_ORANGE,
  ],
  8: [INK_GREEN, INK_BLUE, INK_GREEN, INK_BLUE, INK_GREEN, INK_BLUE, INK_GREEN, INK_BLUE],
  7: [INK_ORANGE, INK_ORANGE, INK_ORANGE, INK_BLUE, INK_GREEN, INK_BLUE, INK_GREEN],
};
export const BAMBOO_LAYOUTS = {
  1: [[0.5, 0.5, 1.7]],
  2: [
    [0.5, 0.3],
    [0.5, 0.7],
  ],
  3: [
    [0.5, 0.24],
    [0.34, 0.66],
    [0.66, 0.66],
  ], //                   [observed] tray census cell 31
  4: [
    [0.33, 0.3],
    [0.67, 0.3],
    [0.33, 0.7],
    [0.67, 0.7],
  ],
  5: [
    [0.3, 0.26],
    [0.7, 0.26],
    [0.5, 0.5],
    [0.3, 0.74],
    [0.7, 0.74],
  ],
  6: [
    [0.28, 0.32],
    [0.5, 0.32],
    [0.72, 0.32],
    [0.28, 0.7],
    [0.5, 0.7],
    [0.72, 0.7],
  ], // [observed] cell 19
  // [observed] tray census cell 18: one red bar above two rows of three.
  7: [
    [0.5, 0.18],
    [0.28, 0.52],
    [0.5, 0.52],
    [0.72, 0.52],
    [0.28, 0.83],
    [0.5, 0.83],
    [0.72, 0.83],
  ],
  8: [
    [0.28, 0.3],
    [0.44, 0.3],
    [0.6, 0.3],
    [0.76, 0.3],
    [0.28, 0.72],
    [0.44, 0.72],
    [0.6, 0.72],
    [0.76, 0.72],
  ],
  9: [
    [0.26, 0.24],
    [0.5, 0.24],
    [0.74, 0.24],
    [0.26, 0.5],
    [0.5, 0.5],
    [0.74, 0.5],
    [0.26, 0.76],
    [0.5, 0.76],
    [0.74, 0.76],
  ],
};
export const BAMBOO_COLOURS = {
  3: [INK_NAVY, INK_BAMBOO, INK_BAMBOO],
  6: [INK_NAVY, INK_NAVY, INK_NAVY, INK_BAMBOO, INK_BAMBOO, INK_BAMBOO],
  7: [INK_RED, INK_BAMBOO, INK_NAVY, INK_BAMBOO, INK_BAMBOO, INK_NAVY, INK_BAMBOO],
};
