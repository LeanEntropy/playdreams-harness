import "./lib/script-run.mjs";
// Fails when a dev / tweak panel leaked into a web prototype's release build (the recipe in
// engines/web/agent-extensions/_threejs-engineering.md § Dev / tweak panel). A `?tweak=1` query
// check alone still ships the panel and its cheats in `dist`; only a build-time guard (Vite's
// DEV flag, or a `VITE_` flag, around the dynamic import) drops the chunk.
//
//   node .playdreams/scripts/web-release-guard.mjs <abs dist dir> [--marker "<string>"]...
//
// Verdict exit codes (verdict.mjs): 0 pass = clean, 1 fail = a panel marker was found (files
// listed), 2 unverifiable = the dist holds no shipped file, 3 absent = no dist dir given or found.
// Read-only. Markers: the lil-gui library, the recipe's panel strings, and chunks named after a
// panel (tweak-*, panel-*, dev-panel-*). Source maps are skipped (they always quote source);
// only shipped .js/.mjs/.html/.css files are scanned. Add a project's own cheat strings with
// --marker.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "web-release-guard";
export const DEFAULT_MARKERS = ["lil-gui", "Copy changed values as JSON"];
const PANEL_CHUNK_RE = /^(tweak|panel|devpanel|dev-panel)[-.]/i;
const SHIPPED_RE = /\.(m?js|html|css)$/i;

/** Pure: which markers appear in a text. */
export const markersIn = (text, markers) => markers.filter((m) => text.includes(m));

/** Read-only walk of a dist dir -> [{ file, found[] }] per leaking file; counts into `seen.files`. */
export function scanDist(dir, markers = DEFAULT_MARKERS, seen = { files: 0 }) {
  const hits = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (SHIPPED_RE.test(name)) {
        seen.files++;
        const found = markersIn(readFileSync(p, "utf8"), markers);
        if (PANEL_CHUNK_RE.test(name)) found.push(`chunk name ${name}`);
        if (found.length) hits.push({ file: relative(dir, p).replaceAll("\\", "/"), found });
      }
    }
  };
  walk(dir);
  return hits;
}

/** Pure: extra --marker values from argv. */
export const markerArgs = (argv) =>
  argv.flatMap((a, i) => (a === "--marker" && argv[i + 1] ? [argv[i + 1]] : []));

function main(argv) {
  const dir = argv[0];
  if (!dir || dir.startsWith("--") || !existsSync(dir) || !statSync(dir).isDirectory())
    return report(
      TOOL,
      absent("no dist dir given or found (usage: <abs dist dir> [--marker s]...)"),
    );
  const seen = { files: 0 };
  const hits = scanDist(dir, [...DEFAULT_MARKERS, ...markerArgs(argv)], seen);
  if (!seen.files)
    return report(TOOL, unverifiable(`no shipped .js/.html/.css in ${dir}: build first`));
  for (const h of hits) console.log(`[${TOOL}] LEAK ${h.file}: ${h.found.join(", ")}`);
  const counts = { checked: seen.files, of: seen.files, unit: "shipped file(s)" };
  if (!hits.length)
    return report(TOOL, verdict({ status: "pass", ...counts, detail: "no dev panel" }));
  return report(
    TOOL,
    verdict({
      status: "fail",
      ...counts,
      reason: `${hits.length} file(s) carry a dev panel: gate its import on Vite's DEV flag (or a VITE_ flag), not only on a query param`,
    }),
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exit(main(process.argv.slice(2)));
