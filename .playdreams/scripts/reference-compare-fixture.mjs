#!/usr/bin/env node
// reference-compare-fixture — the POSITIVE CONTROL for `reference-compare.mjs`.
//
//   node .playdreams/scripts/reference-compare-fixture.mjs --out <dir>
//
// WHY A GENERATOR AND NOT A COMMITTED PNG. Every check in this pipeline must be demonstrated to
// fire on the frozen bad corpus AND to pass a good candidate — a check nobody has watched fail is
// not a check, and a check nobody has watched PASS is worse: it is a check that might simply
// always fail. The frozen `remediation-2026-08-09` corpus supplies the bad side. This supplies the
// good side, and it does it by CONSTRUCTION rather than by copying the reference frame: the screen
// below is drawn from independently written numbers — pitch 114x138 at origin (20,340), four 2x2
// clusters, the bands at 20-95 / 110-241 / 340-1019 / 1122-1223 — which is the reference geometry
// stated a second time, in a second place, by hand. Measuring it recovers those numbers or the
// instrument is wrong.
//
// It is a SYNTHETIC screen and says so. It is not a fixed build, and passing it is not evidence
// about any build; it is evidence about the instrument.
import "./lib/script-run.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodePng } from "./png-codec.mjs";

export const W = 720,
  H = 1280;
export const BACKDROP = [36, 71, 42]; // H130.3 L0.212 — inside the declared backdrop family
export const TILE = [250, 247, 242]; // H37.5 L0.965 — inside the declared tileBody family
export const DISC = [144, 96, 48]; // the warm bottom-bar brown
export const GLOW = [70, 124, 85]; // the tray stroke: backdrop by colour, +46 luma over it
export const PITCH = { x: 114, y: 138 },
  FACE = { w: 110, h: 128 };
export const BOARD_ORIGIN = { x: 20, y: 340 };
export const CLUSTER_COLS = [0, 1, 4, 5],
  CLUSTER_ROWS = [0, 1, 3, 4];

// Five shapes over the unit square. NONE OF THEM IS A BAR: the ink signature normalises each axis
// independently, so a bar and its rotation are the same signature (reference-measure.mjs states
// that limit). A positive control built on shapes the instrument cannot separate would prove
// nothing about the instrument, so these are separable by construction.
export const SHAPES = {
  corner: (u, v) => u < 0.3 || v > 0.7,
  ring: (u, v) => {
    const d = Math.hypot(u - 0.5, v - 0.5);
    return d < 0.5 && d > 0.32;
  },
  cross: (u, v) => Math.abs(u - 0.5) < 0.15 || Math.abs(v - 0.5) < 0.15,
  dots: (u, v) => (u < 0.4 || u > 0.6) && (v < 0.4 || v > 0.6),
  wedge: (u, v) => v > 0.15 && Math.abs(u - 0.5) < (v - 0.15) * 0.6,
};
export const ROLE_SHAPE = {
  back: "corner",
  settings: "ring",
  tool_left: "cross",
  tool_centre: "dots",
  tool_right: "wedge",
};

const img = (w, h, rgb, alpha = 255) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([rgb[0], rgb[1], rgb[2], alpha], i * 4);
  return { width: w, height: h, data };
};
const put = (c, x, y, rgb, a = 255) => {
  if (x < 0 || y < 0 || x >= c.width || y >= c.height) return;
  const o = (y * c.width + x) * 4;
  c.data[o] = rgb[0];
  c.data[o + 1] = rgb[1];
  c.data[o + 2] = rgb[2];
  c.data[o + 3] = a;
};
const rect = (c, x, y, w, h, rgb) => {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) put(c, i, j, rgb);
};
const disc = (c, cx, cy, r, rgb) => {
  for (let j = Math.ceil(cy - r); j <= cy + r; j++)
    for (let i = Math.ceil(cx - r); i <= cx + r; i++)
      if ((i - cx) ** 2 + (j - cy) ** 2 <= r * r) put(c, i, j, rgb);
};
const shape = (c, name, x, y, side, rgb, alpha = 255) => {
  const f = SHAPES[name];
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++)
      if (f((i + 0.5) / side, (j + 0.5) / side)) put(c, x + i, y + j, rgb, alpha);
};

/**
 * The synthetic gameplay screen. Called with no options it is the POSITIVE control; each option
 * is a NAMED NEGATIVE CONTROL — one deliberate defect, so an invariant can be watched to fire on
 * its own cause rather than only on the frozen corpus where all five fail at once.
 *
 *   bottomBarShiftY  move the bottom bar off its band          -> bandGeometry
 *   fillBoardGaps    close the gaps between the four clusters  -> boardSilhouette
 *   pitch / face     redraw the board at a different tile step -> tilePitchAspect
 *   tile             repaint the tile bodies                   -> paletteFamilies
 */
export function goodCapture(opts = {}) {
  const pitch = opts.pitch ?? PITCH,
    face = opts.face ?? FACE,
    tile = opts.tile ?? TILE;
  const cols = opts.fillBoardGaps ? [0, 1, 2, 3, 4, 5] : CLUSTER_COLS;
  const rows = opts.fillBoardGaps ? [0, 1, 2, 3, 4] : CLUSTER_ROWS;
  const barY = 1173 + (opts.bottomBarShiftY ?? 0);
  const c = img(W, H, BACKDROP);
  // HUD: the two control discs, centred on the reference band 20-95.
  disc(c, 54, 58, 38, DISC);
  disc(c, 665, 58, 38, DISC);
  shape(c, ROLE_SHAPE.back, 32, 36, 44, TILE);
  shape(c, ROLE_SHAPE.settings, 643, 36, 44, TILE);
  // Tray: an outline container, two horizontal strokes and two verticals.
  rect(c, 195, 110, 336, 12, GLOW);
  rect(c, 195, 230, 336, 12, GLOW);
  rect(c, 195, 122, 12, 108, GLOW);
  rect(c, 519, 122, 12, 108, GLOW);
  // Board: four 2x2 clusters at the measured pitch.
  for (const j of rows)
    for (const i of cols)
      rect(c, BOARD_ORIGIN.x + i * pitch.x, BOARD_ORIGIN.y + j * pitch.y, face.w, face.h, tile);
  // Bottom bar: the three tool discs, spanning the reference band 1122-1223.
  ["tool_left", "tool_centre", "tool_right"].forEach((role, k) => {
    const cx = 179 + k * 182;
    disc(c, cx, barY, 51, DISC);
    shape(c, ROLE_SHAPE[role], cx - 30, barY - 30, 60, TILE);
  });
  return c;
}

/** One icon asset per role: the same shape, alone on transparency. */
export function iconAsset(role) {
  const c = img(40, 46, [0, 0, 0], 0);
  shape(c, ROLE_SHAPE[role], 4, 7, 32, [230, 230, 230]);
  return c;
}

/**
 * `doubleBind` is the fifth named negative control: two roles pointed at ONE asset, which is the
 * frozen corpus's own defect (gear on two roles, chevron on two) reproduced in isolation so
 * iconRoleIdentity can be watched to fire on that cause alone. -> iconRoleIdentity
 */
export function write(outDir, opts = {}) {
  mkdirSync(join(outDir, "icons"), { recursive: true });
  const name = opts.captureName ?? "good-capture.png";
  writeFileSync(join(outDir, name), encodePng(goodCapture(opts)));
  const roles = Object.keys(ROLE_SHAPE).map((role) => {
    writeFileSync(join(outDir, "icons", `icon-${role}.png`), encodePng(iconAsset(role)));
    const bound = opts.doubleBind && role === "tool_centre" ? "back" : role;
    return {
      role,
      iconTexture: `icons/icon-${bound}.png`,
      emits: `${role}_pressed`,
      badgeLabel: null,
    };
  });
  const bindings = {
    schemaVersion: 1,
    note: "SYNTHETIC control for reference-compare.mjs — five roles, five distinct assets, five distinct signals. Not a build.",
    roles,
  };
  const bindingsName = opts.bindingsName ?? "icon-role-bindings.json";
  writeFileSync(join(outDir, bindingsName), `${JSON.stringify(bindings, null, 1)}\n`);
  return { capture: join(outDir, name), bindings: join(outDir, bindingsName), assetRoot: outDir };
}

const invokedDirectly = process.argv[1]
  ?.replaceAll("\\", "/")
  .endsWith("reference-compare-fixture.mjs");
if (invokedDirectly) {
  const i = process.argv.indexOf("--out");
  if (i < 0 || !process.argv[i + 1]) {
    process.stderr.write("reference-compare-fixture: --out <dir> is required\n");
    process.exit(2);
  }
  const w = write(process.argv[i + 1]);
  process.stdout.write(`${JSON.stringify(w, null, 1)}\n`);
}
