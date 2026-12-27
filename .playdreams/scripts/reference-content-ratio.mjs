#!/usr/bin/env node
// reference-content-ratio — does the RENDERED content fit its RENDERED container?
//
//   node .playdreams/scripts/reference-content-ratio.mjs --capture <png> --roles <roles.json> [--json <out>]
//
// THE FAILURE THIS EXISTS FOR, and nothing else covered it. The power-up icons shipped
// about 24% oversized. The cause was a mask that read "bright and warm" and returned the
// disc's own lighter inner face — 51 px across — instead of the 33-40 px glyph sitting on
// it, giving 51/70 = 0.729, which is exactly the figure that was recorded. The director
// caught it by eye. Every instrument was green:
//
//   - `slot-validate` compares an asset against its DECLARED canvas and content bounds.
//     A perfectly centred icon whose declared bounds are already too large passes.
//   - `reference-compare` normalises an icon's ink signature to establish IDENTITY —
//     which asset a region resolves to — and never establishes SCALE.
//
// CENTROID CONSTRAINS POSITION, NOT SIZE. That is the whole gap: every check asked where
// the ink was, none asked how big it was relative to the thing it sits inside.
//
// WHY A GLOBAL BAND AND NOT PER-ROLE — a judgement, stated so it can be argued with.
// The mahjong run measured ink-width/disc-width at 0.46-0.69 across FIVE roles, and the
// spread sits inside measurement noise on a ~70 px disc (a pixel of mask threshold moves
// the ratio by ~0.03). Five buttons drawn from one sprite family carrying five different
// "correct" ratios is a claim that needs evidence, not a default — and the same corollary
// that caught the original defect applies here: when a measurement yields several values
// where the artefact suggests one, suspect the instrument. So the default is ONE band for
// all roles, and a per-role band is accepted only when the role declares `citedMeasurement`
// — the same rule the comparison uses, where a tolerance tightens only with a citation.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { decodePng } from "./png-codec.mjs";

export const SCHEMA_VERSION = 1;

// Measured on the mahjong corpus: five roles, ink-width/disc-width, min 0.46 max 0.69.
// The band is those bounds, not a rounder number, so re-deriving it on a second corpus is
// a visible change rather than a quiet one. CALIBRATED ON ONE CORPUS — it catches this
// build's defect (0.729) and is unvalidated on a second game.
export const GLOBAL_BAND = { min: 0.46, max: 0.69 };
export const BAND_DERIVATION =
  "5 roles on one 2D corpus; ink-width/disc-width; min 0.46 max 0.69; spread within mask-threshold noise on a ~70px disc";

/**
 * Ink bounding box inside a container box. `isInk(r,g,b)` is supplied by the caller —
 * the mask is the thing that got this wrong last time, so it is an argument, never a
 * constant buried here.
 */
export function inkBoxWithin(p, box, isInk) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let n = 0;
  const xEnd = Math.min(p.width, box.x + box.w);
  const yEnd = Math.min(p.height, box.y + box.h);
  for (let y = Math.max(0, box.y); y < yEnd; y += 1)
    for (let x = Math.max(0, box.x); x < xEnd; x += 1) {
      const i = (y * p.width + x) * 4;
      if (p.data[i + 3] < 128) continue;
      if (!isInk(p.data[i], p.data[i + 1], p.data[i + 2])) continue;
      n += 1;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  if (!n) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, pixels: n };
}

// THE MASK IS VALIDATED AGAINST THE BACKGROUND IT SITS ON, not just against the frame.
// A threshold on luminance alone cannot separate two things that differ in hue, which is
// precisely how the disc's warm inner face was returned instead of the warm glyph.
export function makeInk(spec) {
  const { lumaMin = 0, rMin = 0, gMin = 0, bMax = 255, gMinusB = null } = spec ?? {};
  return (r, g, b) => {
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    if (l < lumaMin || r < rMin || g < gMin || b > bMax) return false;
    if (gMinusB !== null && g - b < gMinusB) return false;
    return true;
  };
}

// THE DENOMINATOR IS DETECTED, NOT DECLARED. The first version divided by a rectangle
// supplied in roles.json, which is a declared-bounds check wearing a rendered numerator —
// the same shape as `slot-validate` passing a centred icon whose declared bounds were
// already too large. A stale or simply wrong rectangle silently sets the answer. So the
// container is found in the SAME capture with its own mask, and the role declares a
// generous `search` region to look inside rather than the answer itself.
export function detectContainer(p, role) {
  const search = role.search ?? { x: 0, y: 0, w: p.width, h: p.height };
  return inkBoxWithin(p, search, makeInk(role.containerMask));
}

export function ratioVerdict(p, rolesDoc) {
  const roles = Array.isArray(rolesDoc?.roles) ? rolesDoc.roles : [];
  const problems = [];
  const results = [];

  // C3 — ENUMERATE EVERY ROLE BEFORE TESTING ANY RATIO. A ratio check over an empty role
  // list is the same vacuous pass this method keeps finding, and it would report success
  // for a screen with no icons on it at all.
  if (!roles.length)
    return {
      ok: false,
      problems: [
        "roles[] is empty — a content-to-container check over zero roles passes by measuring nothing. Declare every rendered role before testing any ratio.",
      ],
      results,
      band: GLOBAL_BAND,
    };

  const seen = new Set();
  for (const [i, r] of roles.entries()) {
    const where = `roles[${i}]${r?.id ? ` (${r.id})` : ""}`;
    if (!r?.id) {
      problems.push(`${where}: no id`);
      continue;
    }
    if (seen.has(r.id)) problems.push(`${where}: duplicate role id`);
    seen.add(r.id);
    if (!r.containerMask) {
      problems.push(
        `${where}: no containerMask — the denominator must be DETECTED in this capture, not declared as a rectangle. A declared box is the defect this check exists to catch, one level up.`,
      );
      continue;
    }
    if (!r.ink) {
      problems.push(
        `${where}: no ink mask spec — the mask is what got this wrong last time, so it must be declared per role, never assumed`,
      );
      continue;
    }

    // A per-role band is accepted ONLY with a cited measurement. Without one, five roles
    // from one sprite family would silently carry five different "correct" sizes.
    let band = GLOBAL_BAND;
    let bandSource = "global";
    if (r.band) {
      if (!r.citedMeasurement) {
        problems.push(
          `${where}: declares its own band without a citedMeasurement. A per-role band is art direction; without a citation it is measurement noise recorded as a design difference.`,
        );
        continue;
      }
      band = r.band;
      bandSource = `per-role (${r.citedMeasurement})`;
    }

    const container = detectContainer(p, r);
    if (!container) {
      problems.push(
        `${where}: the containerMask found NOTHING in the search region — the container could not be detected, and a role whose denominator cannot be measured is UNVERIFIED, not passing`,
      );
      results.push({
        id: r.id,
        width: null,
        height: null,
        band,
        bandSource,
        status: "NOT MEASURED",
      });
      continue;
    }
    const ink = inkBoxWithin(p, container, makeInk(r.ink));
    if (!ink) {
      problems.push(
        `${where}: the ink mask found NOTHING inside the detected container — UNVERIFIED, not passing`,
      );
      results.push({
        id: r.id,
        width: null,
        height: null,
        band,
        bandSource,
        status: "NOT MEASURED",
      });
      continue;
    }

    // BOTH AXES, INDEPENDENTLY. The original defect was ~1.5x in HEIGHT — the numeral stood
    // at the disc's own height and spilled over the rim — so a width-only ratio is invisible
    // to the very failure this check was built for whenever width stays in band.
    const width = Number((ink.w / container.w).toFixed(4));
    const height = Number((ink.h / container.h).toFixed(4));
    const bad = [
      ["width", width],
      ["height", height],
    ].filter(([, v]) => v < band.min || v > band.max);
    results.push({
      id: r.id,
      width,
      height,
      inkBox: ink,
      container,
      band,
      bandSource,
      status: bad.length ? "FAIL" : "PASS",
    });
    for (const [axis, v] of bad)
      problems.push(
        `${where}: content/container ${axis} = ${v}, outside ${band.min}-${band.max} (${bandSource}). ` +
          (v > band.max
            ? `The content is too LARGE for its container on ${axis} — the shape of the icons that shipped oversized, where the numeral stood at the disc's own height and spilled over the rim.`
            : `The content is too SMALL for its container on ${axis}.`),
      );
  }
  return {
    ok: problems.length === 0,
    problems,
    results,
    band: GLOBAL_BAND,
    bandDerivation: BAND_DERIVATION,
  };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const capture = flag("capture");
  const rolesPath = flag("roles");
  if (!capture || !rolesPath) {
    console.error("usage: --capture <png> --roles <roles.json> [--json <out>]");
    process.exit(2);
  }
  if (!existsSync(capture)) {
    console.error(`[X] capture not found: ${capture}`);
    process.exit(1);
  }
  let roles = null;
  try {
    roles = JSON.parse(readFileSync(rolesPath, "utf8"));
  } catch (e) {
    console.error(`[X] ${rolesPath} is not valid JSON: ${e.message}`);
    process.exit(1);
  }
  const v = ratioVerdict(decodePng(readFileSync(capture)), roles);
  const out = flag("json");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...v }, null, 2) + "\n");
  }
  for (const r of v.results)
    console.log(
      `  ${r.status === "PASS" ? "[V]" : "[X]"} ${r.id.padEnd(20)} w=${r.width ?? "—"} h=${r.height ?? "—"}  band ${r.band.min}-${r.band.max} (${r.bandSource})`,
    );
  if (v.ok) {
    console.log(`[content-ratio] [V] ${v.results.length} role(s) within band`);
    console.log(
      "[content-ratio]     contentRatio: PASS — rendered content fits its rendered container; it makes NO claim about identity, position or colour",
    );
    process.exit(0);
  }
  console.error(`[content-ratio] [X] ${v.problems.length} problem(s):`);
  for (const p of v.problems) console.error(`  - ${p}`);
  process.exit(1);
}
