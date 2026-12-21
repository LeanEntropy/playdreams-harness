#!/usr/bin/env node
// jen-asset-qa — run the decidable asset checks (jen-asset-qa-checks.mjs) on PNGs before the Jen
// verdict, and grade by the SMALLEST UNIT: with --grid a sheet is split into cells and fails if
// any one cell fails (a composite is never averaged). Hard findings fail; heuristics only warn.
//   node .playdreams/scripts/jen-asset-qa.mjs --in hero.png [--in b.png] [--grid 4x4]
//     [--expect alpha|opaque] [--key #FF00FF] [--allow-holes] [--as-reference] [--halo-max 0.05] [--json out.json]
//     [--master glyph.png [--glyph-min-iou 0.8] [--glyph-ink-tol 0.2]]   (glyph silhouette vs the master;
//     a missing, unreadable or inkless master is unverifiable)
// A painted drop shadow under the opaque core warns `painted-shadow`; --json carries each alpha
// unit's `shadow` census (foot, band, boxWithBand, boxWithoutBand) — anchor on boxWithoutBand.
// The census is an ADVISORY heuristic (`advisory: true`): it never moves the verdict. A unit it
// cannot judge (all soft alpha — glows, particles — or a too-flat core) is `unverifiable`, and
// the pass detail counts those units so nothing claims a shadow check ran on them.
// Exit (lib/verdict-outcome.mjs): 0 pass; 1 verdict-no (a unit failed a hard check) or a usage
// error; 2 unverifiable (an unreadable input or master); 4 tool-failed (the script crashed).
import "./lib/script-run.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { pngDeclaresAlpha, qaImage, splitGrid } from "./jen-asset-qa-checks.mjs";
import { GLYPH_INK_TOL, GLYPH_MIN_IOU, inkMask } from "./jen-asset-qa-glyph.mjs";
import { shadowCensus } from "./jen-asset-qa-shadow.mjs";
import { installCrashGuard, reportOutcome, withOutcome } from "./lib/verdict-outcome.mjs";
import { decodePng } from "./png-codec.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "jen-asset-qa";
// A unit failed a hard check: the asset was judged and found wanting.
const verdictNo = (o) => withOutcome(verdict(o), "verdict-no", "qa-findings");

function hexKey(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? "");
  return m
    ? { r: Number.parseInt(m[1], 16), g: Number.parseInt(m[2], 16), b: Number.parseInt(m[3], 16) }
    : null;
}

function unitsOf({ path, buf }, opts) {
  let img = null;
  try {
    img = decodePng(buf);
  } catch (e) {
    return [{ unit: path, findings: [{ severity: "fail", check: "decode", message: e.message }] }];
  }
  if (opts.expect !== "opaque" && !pngDeclaresAlpha(buf))
    return [
      {
        unit: path,
        findings: [{ severity: "fail", check: "no-alpha", message: "no alpha channel in the PNG" }],
      },
    ];
  // Alpha units also carry the advisory painted-shadow census (core box with and without the band).
  const unit = (name, im) =>
    opts.expect === "opaque"
      ? { unit: name, findings: qaImage(im, opts) }
      : {
          unit: name,
          findings: qaImage(im, opts),
          shadow: { ...shadowCensus(im), advisory: true },
        };
  if (!opts.grid) return [unit(path, img)];
  return splitGrid(img, opts.grid.cols, opts.grid.rows).map((c) =>
    unit(`${path}#${c.row},${c.col}`, c.img),
  );
}

// The glyph master as an image, or the reason it cannot grade anything (never a silent pass).
function loadMaster({ path, buf }) {
  if (!buf) return { why: `glyph master ${path} is missing` };
  try {
    const img = decodePng(buf);
    return inkMask(img).some(Boolean) ? { img } : { why: `glyph master ${path} has no ink` };
  } catch (e) {
    return { why: `glyph master ${path} is unreadable: ${e.message}` };
  }
}

export function qaFiles(files, opts = {}) {
  if (opts.master) {
    const m = loadMaster(opts.master);
    if (m.why) return { units: [], v: unverifiable(m.why, { unit: "unit(s)" }) };
    opts = { ...opts, master: m.img };
  }
  const units = files.flatMap((f) => unitsOf(f, opts));
  const failed = units.filter((u) => u.findings.some((f) => f.severity === "fail"));
  const warns = units.reduce(
    (n, u) => n + u.findings.filter((f) => f.severity === "warn").length,
    0,
  );
  const n = units.length;
  const blind = units.filter((u) => u.shadow?.status === "unverifiable").length;
  const shadowNote = blind ? `; shadow census (advisory) unverifiable on ${blind} unit(s)` : "";
  const describe = (u) =>
    `${u.unit}: ${u.findings
      .filter((f) => f.severity === "fail")
      .map((f) => f.message)
      .join("; ")}`;
  const v = failed.length
    ? verdictNo({
        status: "fail",
        checked: n,
        of: n,
        unit: "unit(s)",
        reason: failed.slice(0, 5).map(describe).join(" | "),
      })
    : verdict({
        status: "pass",
        checked: n,
        of: n,
        unit: "unit(s)",
        detail: `${warns} warning(s)${shadowNote}`,
      });
  return { units, v };
}

function main(argv) {
  const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const inputs = argv.flatMap((a, i) => (a === "--in" ? [argv[i + 1]] : []));
  if (!inputs.length)
    return report(
      TOOL,
      verdict({ status: "fail", unit: "unit(s)", reason: "usage: --in <file.png> [--in ...]" }),
    );
  const grid = /^(\d+)x(\d+)$/.exec(flag("--grid") ?? "");
  const opts = {
    expect: flag("--expect") ?? "alpha",
    key: hexKey(flag("--key")),
    allowHoles: argv.includes("--allow-holes"),
    asReference: argv.includes("--as-reference"),
    haloMax: Number(flag("--halo-max") ?? 0.05),
    grid: grid ? { cols: Number(grid[1]), rows: Number(grid[2]) } : null,
    glyphMinIou: Number(flag("--glyph-min-iou") ?? GLYPH_MIN_IOU),
    glyphInkTol: Number(flag("--glyph-ink-tol") ?? GLYPH_INK_TOL),
  };
  const master = flag("--master");
  if (master) opts.master = { path: master, buf: existsSync(master) ? readFileSync(master) : null };
  // A candidate that cannot be read grades nothing: unverifiable, naming it — never a crash.
  const bad = [];
  const files = inputs.flatMap((path) => {
    try {
      return [{ path, buf: readFileSync(path) }];
    } catch (e) {
      bad.push(`${path} (${e.code ?? e.message})`);
      return [];
    }
  });
  const { units, v } = bad.length
    ? { units: [], v: unverifiable(`unreadable input: ${bad.join(", ")}`, { unit: "unit(s)" }) }
    : qaFiles(files, opts);
  for (const u of units)
    for (const f of u.findings)
      console.error(`[${TOOL}] ${u.unit} ${f.severity}:${f.check} ${f.message}`);
  if (flag("--json"))
    writeFileSync(flag("--json"), `${JSON.stringify({ units, verdict: v }, null, 2)}\n`);
  return reportOutcome(report, TOOL, v);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  installCrashGuard(TOOL);
  process.exit(main(process.argv.slice(2)));
}
