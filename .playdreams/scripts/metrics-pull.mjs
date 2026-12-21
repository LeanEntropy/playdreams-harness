#!/usr/bin/env node
// metrics-pull — Dani's pull of MEASURED store and analytics metrics into one long-format CSV.
//
//   node .playdreams/scripts/metrics-pull.mjs --source ga4|play|admob|all [--since YYYY-MM-DD]
//        [--until YYYY-MM-DD] [--retention-days N] [--dry-run] [--out <dir>] [--project <dir>]
//
// Defaults: --since today-28 (UTC), --until yesterday (UTC), --retention-days 45 (GA4 retention
// cohorts span [until-44, until], independent of --since), --project the cwd, --out
// <project>/.playdreams/var/dani/metrics. Writes <out>/daily-metrics.csv
// (date,source,metric,value,dimension_key,dimension_value) and <out>/<source>-raw.csv, both merged
// idempotently: a re-pull of a date replaces its rows, never duplicates them.
// --dry-run: no env, no network; writes ONLY <out or tmpdir/metrics-pull>/dry-run/*.sample.csv and
// never opens the measured files.
// Exit: 0 every source ok · 1 bad arguments · 2 a source failed (a thrown pull, or a failed
// mandatory report) — the rows of every report that did succeed are still written.
// Credentials resolve through lib/env-layers.mjs; values are never printed, errors name the variable.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import * as admob from "./lib/metrics-admob.mjs";
import { objectsToCsv, parseCsv } from "./lib/metrics-csv.mjs";
import * as ga4 from "./lib/metrics-ga4.mjs";
import { mergeRows, NORMALIZED_COLUMNS, RAW_COLUMNS } from "./lib/metrics-normalize.mjs";
import * as play from "./lib/metrics-play.mjs";
import { projectTempFile } from "./lib/project-tmp.mjs";
import { EXIT } from "./verdict.mjs";

export const ADAPTERS = { ga4, play, admob };
const DAILY = "daily-metrics";

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const shift = (iso, n) => ga4.addDays(iso, n);
const validDate = (s) =>
  typeof s === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export function parseArgs(argv, { now = Date.now } = {}) {
  const a = { source: undefined, dryRun: false, retentionDays: 45 };
  const value = (i, flag) => {
    const v = argv[i];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--dry-run") a.dryRun = true;
    else if (t === "--source") a.source = value(++i, t);
    else if (t === "--since") a.since = value(++i, t);
    else if (t === "--until") a.until = value(++i, t);
    else if (t === "--out") a.out = value(++i, t);
    else if (t === "--project") a.project = value(++i, t);
    else if (t === "--retention-days") a.retentionDays = Number(value(++i, t));
    else throw new Error(`unknown argument: ${t}`);
  }
  const ids = Object.keys(ADAPTERS);
  if (a.source !== "all" && !ids.includes(a.source))
    throw new Error(`--source must be one of: ${[...ids, "all"].join(", ")}`);
  const today = isoDay(now());
  const since = a.since ?? shift(today, -28);
  const until = a.until ?? shift(today, -1);
  for (const [flag, v] of [
    ["--since", since],
    ["--until", until],
  ])
    if (!validDate(v)) throw new Error(`${flag} must be a real YYYY-MM-DD date (got "${v}")`);
  if (since > until) throw new Error(`--since (${since}) is after --until (${until})`);
  if (!Number.isInteger(a.retentionDays) || a.retentionDays < 1)
    throw new Error("--retention-days must be a positive integer");
  const project = resolve(a.project ?? process.cwd());
  return {
    sources: a.source === "all" ? ids : [a.source],
    since,
    until,
    retentionSince: shift(until, -(a.retentionDays - 1)),
    dryRun: a.dryRun,
    out: a.out ? resolve(a.out) : join(project, ".playdreams", "var", "dani", "metrics"),
    explicitOut: Boolean(a.out),
    project,
  };
}

function readRows(fsLike, file) {
  return fsLike.existsSync(file) ? parseCsv(fsLike.readFileSync(file, "utf8")).rows : [];
}

// Raw dump merge: same natural key minus the value, so a re-pulled figure replaces the old one.
function mergeRaw(existing, fresh) {
  const key = (r) =>
    RAW_COLUMNS.filter((c) => c !== "value")
      .map((c) => r[c] ?? "")
      .join("|");
  const map = new Map();
  for (const r of existing) map.set(key(r), r);
  for (const r of fresh) map.set(key(r), r);
  return [...map.values()].sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0));
}

async function pullSource(adapter, ctx) {
  const res = await adapter.fetchRaw({
    since: ctx.args.since,
    until: ctx.args.until,
    retentionSince: ctx.args.retentionSince,
    env: ctx.env,
    fetchFn: ctx.fetchFn,
    now: ctx.now,
    root: ctx.args.project,
  });
  const failedMandatory = (res.failedReports ?? []).filter((r) =>
    adapter.MANDATORY_REPORTS.includes(r),
  );
  return { raw: res.raw ?? [], notes: res.notes ?? [], failedMandatory };
}

async function runDry({ args, fsLike }) {
  const dir = join(
    args.explicitOut ? args.out : projectTempFile("metrics-pull", { root: args.root }),
    "dry-run",
  );
  fsLike.mkdirSync(dir, { recursive: true });
  const written = [];
  let all = [];
  for (const sid of args.sources) {
    const adapter = ADAPTERS[sid];
    const raw = adapter.sampleRaw({ since: args.since, until: args.until });
    all = all.concat(adapter.normalize(raw));
    const file = join(dir, `${sid}-raw.sample.csv`);
    fsLike.writeFileSync(file, objectsToCsv(RAW_COLUMNS, raw));
    written.push(file);
  }
  const file = join(dir, `${DAILY}.sample.csv`);
  fsLike.writeFileSync(file, objectsToCsv(NORMALIZED_COLUMNS, mergeRows([], all)));
  written.push(file);
  return {
    written,
    rows: all.length,
    notes: ["dry-run: SAMPLE rows, no network, measured files untouched"],
    failed: [],
    exitCode: EXIT.pass,
  };
}

export async function runPull({
  args,
  env = process.env,
  fetchFn = fetch,
  fsLike = nodeFs,
  now = Date.now,
}) {
  if (args.dryRun) return runDry({ args, fsLike });
  const ctx = { args, env, fetchFn, now };
  const written = [];
  const notes = [];
  const failed = [];
  let fresh = [];
  fsLike.mkdirSync(args.out, { recursive: true });
  for (const sid of args.sources) {
    const adapter = ADAPTERS[sid];
    let r;
    try {
      r = await pullSource(adapter, ctx);
    } catch (e) {
      failed.push({ source: sid, reason: e.message });
      notes.push(`${sid}: FAILED — ${e.message}`);
      continue;
    }
    for (const n of r.notes) notes.push(`${sid}: ${n}`);
    if (r.failedMandatory.length)
      failed.push({ source: sid, reason: `${r.failedMandatory.join(", ")} report(s) failed` });
    if (r.raw.length === 0) continue;
    fresh = fresh.concat(adapter.normalize(r.raw));
    const rawFile = join(args.out, `${sid}-raw.csv`);
    fsLike.writeFileSync(
      rawFile,
      objectsToCsv(RAW_COLUMNS, mergeRaw(readRows(fsLike, rawFile), r.raw)),
    );
    written.push(rawFile);
  }
  if (fresh.length) {
    const file = join(args.out, `${DAILY}.csv`);
    fsLike.writeFileSync(
      file,
      objectsToCsv(NORMALIZED_COLUMNS, mergeRows(readRows(fsLike, file), fresh)),
    );
    written.push(file);
  }
  return {
    written,
    rows: fresh.length,
    notes,
    failed,
    exitCode: failed.length ? EXIT.unverifiable : EXIT.pass,
  };
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`metrics-pull: ${e.message}`);
    return EXIT.fail;
  }
  if (!args.dryRun) loadEnvOrExit(args.project);
  const res = await runPull({ args });
  const range = `${args.since}..${args.until}${args.dryRun ? " (DRY-RUN, sample data)" : ""}`;
  console.log(`metrics-pull: ${args.sources.join(",")} ${range}`);
  for (const n of res.notes) console.log(`  note: ${n}`);
  for (const p of res.written) console.log(`  wrote ${p}`);
  console.log(`  ${res.rows} normalized row(s) (measured${args.dryRun ? " — SAMPLE" : ""})`);
  for (const f of res.failed) console.error(`  FAILED ${f.source}: ${f.reason}`);
  return res.exitCode;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`metrics-pull: fatal: ${e.message}`);
      process.exit(EXIT.unverifiable);
    },
  );
}
