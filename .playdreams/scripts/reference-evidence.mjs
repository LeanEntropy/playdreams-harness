// reference-evidence — the paired images `reference-compare.mjs` writes, one per invariant.
//
// WHY A PAIRED IMAGE AND NOT A DIFF. A difference image is a distance wearing a picture's
// clothes, and a distance is what plan §5.2 forbids. These put the pinned footage frame and the
// build capture SIDE BY SIDE with the measured feature drawn on each — the band edges, the cluster
// boxes, the pitch step, the sampled colour, the matched icon — and name the discrepancies in
// words underneath. A reader can check the instrument by eye, which a scalar never permits.
//
// The 5x7 font is here so a panel can say what it is. An unlabelled pair of screenshots is an
// exhibit nobody can cite six weeks later.
import { encodePng } from "./png-codec.mjs";

// 5x7, MSB-left, 7 rows per glyph.
export const FONT = {
  A: "0e11111f111111",
  B: "1e11111e11111e",
  C: "0e11101010110e",
  D: "1e11111111111e",
  E: "1f10101e10101f",
  F: "1f10101e101010",
  G: "0e11101711110f",
  H: "1111111f111111",
  I: "0e04040404040e",
  J: "0702020202120c",
  K: "11121418141211",
  L: "1010101010101f",
  M: "111b1515111111",
  N: "11191513111111",
  O: "0e11111111110e",
  P: "1e11111e101010",
  Q: "0e11111115120d",
  R: "1e11111e141211",
  S: "0f10100e01011e",
  T: "1f040404040404",
  U: "1111111111110e",
  V: "11111111110a04",
  W: "11111115151b11",
  X: "11110a040a1111",
  Y: "11110a04040404",
  Z: "1f01020408101f",
  0: "0e11131519110e",
  1: "040c040404040e",
  2: "0e11010204081f",
  3: "1f02040201110e",
  4: "02060a121f0202",
  5: "1f101e0101110e",
  6: "0608101e11110e",
  7: "1f010204080808",
  8: "0e11110e11110e",
  9: "0e11110f01020c",
  " ": "00000000000000",
  "-": "0000001f000000",
  ":": "00040000000400",
  ".": "00000000000c0c",
  "/": "01020204080810",
  "(": "02040808080402",
  ")": "08040202020408",
  "=": "00001f001f0000",
  ",": "000000000c0408",
  "+": "0004041f040400",
  "!": "04040404040004",
  "#": "0a1f0a0a0a1f0a",
  "%": "11120404040911",
  "'": "04040000000000",
  "[": "0e08080808080e",
  "]": "0e02020202020e",
  ";": "00040000040408",
  '"': "0a0a0000000000",
  _: "0000000000001f",
  "?": "0e110102040004",
};
const glyph = (ch) => FONT[ch] ?? FONT[ch?.toUpperCase?.()] ?? FONT["-"];

export function canvas(w, h, rgb = [18, 18, 20]) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([rgb[0], rgb[1], rgb[2], 255], i * 4);
  return { width: w, height: h, data };
}
export function setPx(c, x, y, rgb) {
  if (x < 0 || y < 0 || x >= c.width || y >= c.height) return;
  const o = (y * c.width + x) * 4;
  c.data[o] = rgb[0];
  c.data[o + 1] = rgb[1];
  c.data[o + 2] = rgb[2];
  c.data[o + 3] = 255;
}
export function fillRect(c, x, y, w, h, rgb) {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) setPx(c, i, j, rgb);
}
export function rectOutline(c, x, y, w, h, rgb, t = 2) {
  fillRect(c, x, y, w, t, rgb);
  fillRect(c, x, y + h - t, w, t, rgb);
  fillRect(c, x, y, t, h, rgb);
  fillRect(c, x + w - t, y, t, h, rgb);
}
export function text(c, s, x, y, rgb, scale = 2) {
  let cx = x;
  for (const ch of String(s)) {
    const g = glyph(ch);
    for (let r = 0; r < 7; r++) {
      const bits = parseInt(g.slice(r * 2, r * 2 + 2), 16);
      for (let b = 0; b < 5; b++)
        if (bits & (1 << (4 - b))) fillRect(c, cx + b * scale, y + r * scale, scale, scale, rgb);
    }
    cx += 6 * scale;
  }
  return cx;
}
/** Copy a decoded PNG into the canvas at (dx,dy). */
export function blit(c, src, dx, dy) {
  for (let y = 0; y < src.height; y++)
    for (let x = 0; x < src.width; x++) {
      const o = (y * src.width + x) * 4;
      setPx(c, dx + x, dy + y, [src.data[o], src.data[o + 1], src.data[o + 2]]);
    }
}

export const INK = {
  head: [235, 235, 235],
  dim: [150, 150, 155],
  good: [120, 210, 130],
  bad: [235, 110, 100],
  mark: [255, 210, 60],
  mark2: [120, 190, 255],
};

/**
 * The standard exhibit: title, two labelled panels, and the named discrepancies underneath.
 * `draw(c, ox, oy, side)` paints the overlay for one side in canvas coordinates.
 */
export function pairedImage({
  title,
  verdict,
  left,
  right,
  leftLabel,
  rightLabel,
  notes = [],
  draw,
}) {
  const PAD = 12,
    HEAD = 64,
    GAP = 8;
  const pw = left.width,
    ph = Math.max(left.height, right.height);
  const foot = 16 + notes.length * 18 + 8;
  const c = canvas(PAD * 2 + pw * 2 + GAP, HEAD + ph + 24 + foot);
  text(c, title.toUpperCase(), PAD, 12, INK.head, 2);
  text(c, verdict.toUpperCase(), PAD, 34, verdict === "PASS" ? INK.good : INK.bad, 2);
  const ly = HEAD,
    lx = PAD,
    rx = PAD + pw + GAP;
  blit(c, left, lx, ly);
  blit(c, right, rx, ly);
  rectOutline(c, lx - 1, ly - 1, pw + 2, ph + 2, INK.dim, 1);
  rectOutline(c, rx - 1, ly - 1, pw + 2, ph + 2, INK.dim, 1);
  if (draw) {
    draw(c, lx, ly, "reference");
    draw(c, rx, ly, "capture");
  }
  text(c, leftLabel.toUpperCase(), lx, ly + ph + 6, INK.dim, 2);
  text(c, rightLabel.toUpperCase(), rx, ly + ph + 6, INK.dim, 2);
  let ny = ly + ph + 30;
  for (const n of notes) {
    text(c, n.toUpperCase(), PAD, ny, INK.bad, 1);
    ny += 18;
  }
  return c;
}

export const toPng = (c) => encodePng(c);
