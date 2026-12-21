#!/usr/bin/env node
// Refuse an EARLY-anchored claim (initial-count, resource-budget, board shape/silhouette) that is
// not anchored to a level START. A LATE-anchored claim (content-census, depth, capacity,
// termination, spawn-budget, reveal-order) needs a different check entirely — a registered span
// and a reveal argument (reference-spans.mjs), never this one. See reference-measurement-anchoring
// rule 2.
//
//   node .playdreams/scripts/footage-level-anchor.mjs --frame <still.png> --calibration <id>
//   node .playdreams/scripts/footage-level-anchor.mjs --claim <claim.json> --calibration <id> [--frames <dir>]
//
// --calibration HAS NO DEFAULT, and that is deliberate. Every entry in CALIBRATIONS was lifted
// from one game's HUD, so a default would silently apply those constants to whatever footage the
// caller passed and return a confident number read off the wrong region. The comment on
// CLIP2_MATCHES_BOX below records what that costs even between two clips of the SAME game. The
// CLI refuses to guess; the exported functions keep their defaults for existing importers.
//
// THE FAILURE THIS EXISTS FOR. The first reading of the reference's level 1 derived "20 tiles" from
// "10 matches x 2". That arithmetic counts tiles consumed FROM THE MOMENT THE OBSERVED SEGMENT
// STARTS, and it equals the level's authored size only if the segment begins at a level start —
// which nothing in the analysis established. Join a level in progress, or jump in with a debug level
// selector, and 20 is a lower bound on what REMAINED, not the size of the level. Every shape claim
// inherits the same flaw: a partially-cleared board is not the authored board. The number happened
// to be right; the reasoning could not know that.
//
// THE PRE-CONDITION IS DECIDABLE FROM THE FOOTAGE ALONE. The reference HUD carries a `Matches N`
// readout that counts pairs taken this level. If it reads anything but 0, tiles have already left
// the board and the frame cannot support a claim about the authored layout. So: read the digits, and
// reject the claim unless the cited frame reads exactly 0.
//
// WHY A TEMPLATE AND NOT AN OCR DEPENDENCY. One glyph has to be recognised — zero — in one fixed
// font at one fixed size. The template below is that glyph, lifted from the anchor frame itself, and
// the match is intersection-over-union on a 10x14 grid. Measured separation on the reference's own
// digits: 0 scores 1.000, and the nearest confusable — 6, which also encloses a hole — scores 0.726,
// then 5 at 0.570, 7 at 0.287 and 1 at 0.248. The threshold sits at 0.85, clear of 6 by 0.12.
import "./lib/script-run.mjs";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { decodePng } from "./png-codec.mjs";

// The `Matches` numeral, normalized to the capture. The caption sits above this band; the digits
// are inside it.
export const MATCHES_BOX = { x0: 0.66, x1: 0.86, y0: 0.073, y1: 0.098 };
export const GRID_W = 10;
export const GRID_H = 14;
export const ZERO_MATCH_MIN = 0.85;

// The reference HUD's numerals are a light mint green on a dark plate.
export const isMint = (d, o) => d[o + 1] > 120 && d[o + 1] > d[o] + 25 && d[o + 1] > d[o + 2] + 20;

/** The digit zero, from clip 1 still f_0003 — the anchor frame this check was built on. */
export const ZERO = [
  "0000111000", "0011111110", "0111111110", "1111000111", "1111000111", "1111000111", "1110000111",
  "1110000111", "1110000111", "1111000111", "1111000111", "1111000111", "0011111110", "0001111100",
].join("").split("").map(Number);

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
  "0001111100", "0001111110", "0011111110", "0111101111", "0111000011", "1110000011", "1110000011",
  "1110000011", "1110000011", "1110000011", "0111000111", "0111101111", "0011111110", "0001111110",
].join("").split("").map(Number);

export const CALIBRATIONS = {
  clip1: { box: MATCHES_BOX, zero: ZERO, from: "clip 1 still f_0003, 576x1280" },
  clip2: { box: CLIP2_MATCHES_BOX, zero: CLIP2_ZERO, from: "clip 2 frame 90, 720x1280" },
};

export function iou(a, b) {
  let i = 0, u = 0;
  for (let k = 0; k < a.length; k++) { if (a[k] && b[k]) i += 1; if (a[k] || b[k]) u += 1; }
  return u ? i / u : 0;
}

/** The mint digits inside the readout box, left to right, each as a GRID_W x GRID_H binary grid. */
export function readDigits(png, box = MATCHES_BOX) {
  const { width: w, height: h, data } = png;
  const x0 = Math.round(box.x0 * w), x1 = Math.round(box.x1 * w);
  const y0 = Math.round(box.y0 * h), y1 = Math.round(box.y1 * h);
  const cols = [];
  for (let x = x0; x < x1; x++) {
    let n = 0;
    for (let y = y0; y < y1; y++) if (isMint(data, (y * w + x) * 4)) n += 1;
    cols.push(n);
  }
  const runs = [];
  let s = null;
  for (let i = 0; i <= cols.length; i++) {
    const on = i < cols.length && cols[i] > 0;
    if (on && s === null) s = i;
    if (!on && s !== null) { if (i - s > 2) runs.push([s, i - 1]); s = null; }
  }
  return runs.map(([a, b]) => {
    let ry0 = Infinity, ry1 = -1;
    for (let y = y0; y < y1; y++)
      for (let x = x0 + a; x <= x0 + b; x++)
        if (isMint(data, (y * w + x) * 4)) { if (y < ry0) ry0 = y; if (y > ry1) ry1 = y; }
    const dw = b - a + 1, dh = ry1 - ry0 + 1, g = [];
    for (let gy = 0; gy < GRID_H; gy++)
      for (let gx = 0; gx < GRID_W; gx++) {
        const sx = x0 + a + Math.floor((gx * dw) / GRID_W);
        const sy = ry0 + Math.floor((gy * dh) / GRID_H);
        g.push(isMint(data, (sy * w + sx) * 4) ? 1 : 0);
      }
    return g;
  });
}

/**
 * Is this frame a level START? Exactly one digit, and that digit is a zero.
 * A frame with no digits at all is NOT an anchor: the HUD is not lit, so this is a title screen,
 * a transition or a fade — the trap V§F records for a different measurement.
 *
 * SCOPE: this answers whether the frame is a valid EARLY anchor (initial-count, resource-budget,
 * board shape/silhouette). It says nothing about a LATE property (content-census, depth, capacity,
 * termination, spawn-budget, reveal-order) — those need a registered span and a reveal argument
 * (reference-spans.mjs), never a start-frame check.
 */
export function anchorVerdict(png, box = MATCHES_BOX, zero = ZERO) {
  const digits = readDigits(png, box);
  if (digits.length === 0)
    return { anchored: false, digits: 0, score: 0, reason: "no Matches readout — the HUD is not lit, so this is not gameplay" };
  if (digits.length > 1)
    return { anchored: false, digits: digits.length, score: 0, reason: `Matches has ${digits.length} digits, so it is at least 10 — the level is well in progress` };
  const score = iou(digits[0], zero);
  return {
    anchored: score >= ZERO_MATCH_MIN,
    digits: 1,
    score,
    reason: score >= ZERO_MATCH_MIN
      ? "Matches reads 0 — no pair has left the board, so this frame shows the AUTHORED EARLY layout (counts, budgets, board shape) — it says nothing about content this game reveals only through later play"
      : `Matches reads a single non-zero digit (zero-match ${score.toFixed(3)} < ${ZERO_MATCH_MIN}) — the level is already in progress`,
  };
}

/**
 * A level-structure claim, checked. Three things have to hold, and the third is what catches a
 * count taken mid-level: the tiles on the board at the start must be exactly twice the matches it
 * takes to clear them. Those are two independent readings of the same level and they must agree.
 */
export function checkClaim(claim, { framesDir = null } = {}) {
  const problems = [];
  const a = claim.anchor;
  if (!a) problems.push("no anchor cited — a level-structure claim must name the frame it was read from");
  else {
    if (a.matches === undefined) problems.push("the anchor does not record the Matches readout at that frame");
    else if (a.matches !== 0) problems.push(`the anchor frame reads Matches ${a.matches}: the level was already in progress, so the board is not the authored one`);
    if (!a.clip || a.frame === undefined) problems.push("the anchor must cite a clip and a frame");
  }
  const c = claim.crossCheck;
  if (!c || c.tilesAtStart === undefined || c.matchesToClear === undefined)
    problems.push("no cross-check: tilesAtStart and matchesToClear must both be recorded");
  else if (c.tilesAtStart !== 2 * c.matchesToClear)
    problems.push(`cross-check fails: ${c.tilesAtStart} tiles at the start is not 2 x ${c.matchesToClear} matches to clear`);
  if (claim.tiles !== undefined && c && c.tilesAtStart !== undefined && claim.tiles !== c.tilesAtStart)
    problems.push(`the claim says ${claim.tiles} tiles but the anchor frame carried ${c.tilesAtStart}`);

  // When the frame is on disk, do not take the recorded Matches value on trust — re-read it.
  let reread = null;
  if (framesDir && a?.frame !== undefined) {
    const path = join(framesDir, `${a.frame}`.endsWith(".png") ? `${a.frame}` : `${a.frame}.png`);
    if (existsSync(path)) {
      reread = anchorVerdict(decodePng(readFileSync(path)));
      if (!reread.anchored) problems.push(`re-read of ${a.frame}: ${reread.reason}`);
    }
  }
  return { ok: problems.length === 0, problems, reread };
}

export function parseArgs(argv) {
  const o = { frame: null, claim: null, frames: null, calibration: null };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") ? argv[i].slice(2).split("=") : [null, null];
    if (!flag) throw new Error(`unexpected argument "${argv[i]}"`);
    if (!(flag in o)) throw new Error(`unknown flag --${flag}`);
    const val = inline ?? argv[++i];
    if (val === undefined) throw new Error(`--${flag} needs a value`);
    o[flag] = val;
  }
  if (Boolean(o.frame) === Boolean(o.claim)) throw new Error("pass either --frame or --claim");
  if (o.calibration === null)
    throw new Error(
      `--calibration is required and has no default: each calibration is lifted from one game's HUD, so guessing one reads a confident number off the wrong region (have: ${Object.keys(CALIBRATIONS).join(", ")})`,
    );
  if (!(o.calibration in CALIBRATIONS))
    throw new Error(`unknown --calibration ${o.calibration} (have: ${Object.keys(CALIBRATIONS).join(", ")})`);
  return o;
}

export function run(argv, log = console.log) {
  const o = parseArgs(argv);
  const cal = CALIBRATIONS[o.calibration];
  if (o.frame) {
    const v = anchorVerdict(decodePng(readFileSync(o.frame)), cal.box, cal.zero);
    log(`${o.frame} [${o.calibration}: ${cal.from}]: ${v.anchored ? "ANCHORED" : "NOT AN ANCHOR"} — ${v.reason}`);
    log(`  digits ${v.digits}, zero-match ${v.score.toFixed(3)} (threshold ${ZERO_MATCH_MIN})`);
    return { ok: v.anchored, verdict: v };
  }
  const claim = JSON.parse(readFileSync(o.claim, "utf8"));
  const r = checkClaim(claim, { framesDir: o.frames });
  log(`level-structure claim ${o.claim}`);
  if (claim.anchor) log(`  anchor: ${claim.anchor.clip} ${claim.anchor.frame}, Matches ${claim.anchor.matches}`);
  if (claim.crossCheck) log(`  cross-check: ${claim.crossCheck.tilesAtStart} tiles at start vs 2 x ${claim.crossCheck.matchesToClear} matches to clear`);
  if (r.reread) log(`  re-read of the anchor frame: ${r.reread.reason}`);
  for (const p of r.problems) log(`    ${p}`);
  log(r.ok ? "footage-level-anchor: PASS" : "footage-level-anchor: REJECTED");
  return r;
}

const invokedDirectly = process.argv[1]?.replaceAll("\\", "/").endsWith("footage-level-anchor.mjs");
if (invokedDirectly) {
  try {
    const { ok } = run(process.argv.slice(2));
    process.exit(ok ? 0 : 1);
  } catch (err) {
    process.stderr.write(`footage-level-anchor: ${err.message}\n`);
    process.exit(2);
  }
}
