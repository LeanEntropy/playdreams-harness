#!/usr/bin/env node
// civcharts — optional CivCharts market data (store charts, games, rank history, trends,
// publishers) from civcharts.com; needs CIVCHARTS_API_KEY in the project .env or the publisher file.
// Usage: node .playdreams/scripts/civcharts.mjs <command> [args] [--all] [--fresh] [--text] [--root <dir>]
//   status                                   endpoints, your quota, label definitions
//   search <q> [--store] [--hq] [--limit]    find games
//   game <id>                                one game (id: android:<package> | ios:<number>)
//   history <id> [--from --to --country --chart]   rank history (>31 days costs 2, >92 costs 3)
//   charts --store <android|ios> --country <us|gb|..> [--chart --category --date --limit]
//   trends | trend <id> | trend-games <id> [--label --offset --limit]
//   publisher <id> [--store --offset --limit] | publishers-watch [--kind --days --offset --limit]
// JSON on stdout (--text: one terse line per row). Exit 0 ok, 3 unavailable (no key, network,
// busy, cooldown, rate or daily limit), 1 API or usage error. Attribution: Data: CivCharts (civcharts.com)
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { ATTRIBUTION, CivchartsError, civchartsGet, ENDPOINTS } from "./lib/civcharts-client.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

const POSITIONAL = { search: "q" };
const FLAGS = new Set(["all", "fresh", "text"]);

/** argv → { endpoint, params, all, fresh, text, root } or { error }. */
export function parseArgs(argv) {
  const [endpoint, ...rest] = argv;
  if (!endpoint || !ENDPOINTS[endpoint]) return { error: `unknown command "${endpoint ?? ""}"` };
  const out = { endpoint, params: {}, all: false, fresh: false, text: false, root: null };
  const free = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) {
      free.push(a);
      continue;
    }
    const name = a.slice(2);
    if (FLAGS.has(name)) out[name] = true;
    else if (i + 1 < rest.length && !rest[i + 1].startsWith("--")) {
      if (name === "root") out.root = rest[++i];
      else out.params[name] = rest[++i];
    } else return { error: `--${name} needs a value` };
  }
  if (free.length > 1) return { error: `unexpected argument "${free[1]}"` };
  if (free.length) out.params[POSITIONAL[endpoint] ?? "id"] = free[0];
  return out;
}

const cell = (v) => (v === null || v === undefined ? "" : typeof v === "object" ? "" : String(v));

/** The terse --text rendering: one line per row, or key: value lines for an object. */
export function textOf(result) {
  const lines = [];
  const row = (r) =>
    typeof r === "object" && r
      ? [
          r.place ?? r.rank,
          r.id,
          r.title ?? r.name,
          r.developerName ?? r.publisher?.name ?? r.publisher,
        ]
          .map(cell)
          .filter(Boolean)
          .join("  ")
      : cell(r);
  const d = result.data;
  if (Array.isArray(d)) for (const r of d) lines.push(row(r));
  else if (d && typeof d === "object") {
    for (const [k, v] of Object.entries(d)) {
      if (Array.isArray(v)) lines.push(`${k}: ${v.length} rows`);
      else if (v && typeof v === "object" && Object.values(v).every(Array.isArray))
        for (const [s, rows] of Object.entries(v)) {
          lines.push(`${k}.${s}:`);
          for (const r of rows) lines.push(`  ${row(r)}`);
        }
      else if (cell(v)) lines.push(`${k}: ${cell(v)}`);
    }
  }
  if (result.asOf) lines.push(`asOf: ${result.asOf}`);
  lines.push(ATTRIBUTION);
  return lines.join("\n");
}

/** Runs one command; returns the exit code. `deps` is the test seam (fetchImpl, osEnv, ...). */
export async function main(
  argv,
  { stdout = process.stdout, stderr = process.stderr, ...deps } = {},
) {
  const a = parseArgs(argv);
  if (a.error) {
    stderr.write(`civcharts: ${a.error} (--help for usage)\n`);
    return EXIT.fail;
  }
  try {
    const r = await civchartsGet({
      ...deps,
      root: a.root ?? deps.root ?? HARNESS_ROOT,
      endpoint: a.endpoint,
      params: a.params,
      all: a.all,
      fresh: a.fresh,
    });
    stdout.write(`${a.text ? textOf(r) : JSON.stringify(r, null, 2)}\n`);
    return EXIT.pass;
  } catch (e) {
    if (!(e instanceof CivchartsError)) throw e;
    stderr.write(`${e.message}\n`);
    return e.kind === "unavailable" ? EXIT.absent : EXIT.fail;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exitCode = await main(process.argv.slice(2));
