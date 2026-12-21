#!/usr/bin/env node
// growth-observe — Dani's join of PULLED metrics and MANUAL UA spend into measured cohorts.
//
//   node .playdreams/scripts/growth-observe.mjs [--metrics <csv>] [--spend <json>] [--dry-run]
//        [--project <dir>]
//
// Reads <project>/.playdreams/var/dani/metrics/daily-metrics.csv (metrics-pull.mjs) and
// <project>/.playdreams/var/dani/ua-spend.json (Dani authors it, ui-schemas/ua-spend-schema.json),
// builds one cohort per spend entry and merges them by id into growth-observations.json, which
// growth-review.mjs reads for the conquest gate. A cohort the data cannot support is SKIPPED with
// a reason, never filled in. Not growth-join.mjs: that file is the pure LTV->CPI->ROAS math.
// Exit 0 written or dry-run · 1 a refused input, a schema-invalid spend file or result (nothing
// written). The step order is metrics-pull.mjs -> growth-observe.mjs -> growth-review.mjs.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GROWTH_OBS_SCHEMA, validateObservations } from "./growth-validate.mjs";
import { parseCsv } from "./lib/metrics-csv.mjs";
import { DANI_DIR, GROWTH_OBSERVATIONS } from "./paths.mjs";
import { validateNode } from "./vfx-validate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const UA_SPEND_SCHEMA = join(HERE, "..", "ui-schemas", "ua-spend-schema.json");
export const DAILY_METRICS = `${DANI_DIR}/metrics/daily-metrics.csv`;
export const UA_SPEND = `${DANI_DIR}/ua-spend.json`;
const PLAY_NOTE = "installs = Play store-listing acquisitions";

const r2 = (x) => Math.round(x * 100) / 100;
const r4 = (x) => Math.round(x * 10000) / 10000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => isoDay(Date.parse(`${iso}T00:00:00Z`) + n * 86400000);

function daysIn([from, to]) {
  const out = [];
  for (let d = from; d <= to && out.length < 3700; d = addDays(d, 1)) out.push(d);
  return out;
}

// Play per-channel installs over the range; null when Play has no row for that traffic source.
function playInstalls(rows, e) {
  const hits = rows.filter(
    (r) =>
      r.source === "play" &&
      r.metric === "store_listing_acquisitions" &&
      r.dimension_key === "install_source" &&
      r.dimension_value === e.playTrafficSource &&
      r.date >= e.dateRange[0] &&
      r.date <= e.dateRange[1],
  );
  return hits.length ? hits.reduce((s, r) => s + Number(r.value), 0) : null;
}

// cohort_users-weighted D1/D7 over the channel group's cohort dates in range.
function channelRetention(rows, e) {
  const byDate = new Map();
  for (const r of rows)
    if (
      r.source === "ga4" &&
      r.dimension_key === "channel_group" &&
      r.dimension_value === e.ga4ChannelGroup
    )
      byDate.set(`${r.date}|${r.metric}`, Number(r.value));
  let users = 0;
  let d1 = 0;
  let d7 = 0;
  let populated = 0;
  for (const day of daysIn(e.dateRange)) {
    const n = byDate.get(`${day}|cohort_users`) ?? 0;
    if (!(n > 0)) continue;
    populated++;
    const a = byDate.get(`${day}|retention_d1`);
    const b = byDate.get(`${day}|retention_d7`);
    if (a === undefined || b === undefined) return { reason: "incomplete retention" };
    users += n;
    d1 += n * a;
    d7 += n * b;
  }
  if (!populated) return { reason: "no channel retention" };
  return { d1: r4(d1 / users), d7: r4(d7 / users) };
}

export function buildCohorts({ metricsRows, spend, today }) {
  const rows = metricsRows ?? [];
  const activeDates = rows
    .filter((r) => r.source === "ga4" && r.metric === "active_users")
    .map((r) => r.date)
    .sort();
  const newestActive = activeDates.at(-1) ?? null;
  const cohorts = [];
  const skipped = [];
  for (const e of spend?.entries ?? []) {
    const skip = (reason) => skipped.push({ id: e.id, reason });
    if (newestActive === null || addDays(e.dateRange[1], 7) > newestActive) {
      skip("d7 not mature");
      continue;
    }
    let installs;
    if (e.installsFrom === "play") installs = playInstalls(rows, e);
    else if (e.installsFrom === "manual") installs = e.installs ?? null;
    else {
      skip("unknown installsFrom");
      continue;
    }
    if (installs === 0) {
      skip("installs zero");
      continue;
    }
    if (installs === null) {
      skip("no installs data");
      continue;
    }
    const ret = channelRetention(rows, e);
    if (ret.reason) {
      skip(ret.reason);
      continue;
    }
    const c = { id: e.id, channel: e.channel, platform: e.platform, dateRange: [...e.dateRange] };
    Object.assign(c, { spendUsd: e.spendUsd, installs, cpiUsd: r2(e.spendUsd / installs) });
    Object.assign(c, { d1: ret.d1, d7: ret.d7 });
    if (e.revenueUsd !== undefined) c.revenueUsd = e.revenueUsd;
    if (e.revenueIsProxy !== undefined) c.revenueIsProxy = e.revenueIsProxy;
    Object.assign(c, { source: "direct", collectedAt: today });
    const notes = [e.note, e.installsFrom === "play" ? PLAY_NOTE : undefined].filter(Boolean);
    if (notes.length) c.note = notes.join("; ");
    cohorts.push(c);
  }
  return { cohorts, skipped };
}

export function mergeObservations(existing, cohorts, today) {
  const fresh = new Map(cohorts.map((c) => [c.id, c]));
  const kept = (existing?.cohorts ?? []).map((c) => fresh.get(c.id) ?? c);
  const seen = new Set(kept.map((c) => c.id));
  const added = cohorts.filter((c) => !seen.has(c.id));
  const meta = { schemaVersion: 1, ...(existing?.meta ?? {}), updatedAt: today };
  return { meta, cohorts: [...kept, ...added] };
}

// Extra rules the draft-07 subset can't express.
function spendRuleErrors(spend) {
  const errors = [];
  for (const [i, e] of (spend.entries ?? []).entries()) {
    const at = `entries[${i}]`;
    const dr = e.dateRange ?? [];
    if (dr.length !== 2 || !(dr[0] <= dr[1]))
      errors.push(`${at}.dateRange: must be [from, to] with from <= to.`);
    if (e.installsFrom === "play" && !e.playTrafficSource)
      errors.push(`${at}: installsFrom "play" needs playTrafficSource.`);
    if (e.installsFrom === "manual" && e.installs === undefined)
      errors.push(`${at}: installsFrom "manual" needs installs.`);
  }
  return errors;
}

const readJson = (fsLike, p) => JSON.parse(fsLike.readFileSync(p, "utf8"));

export function runObserve({
  root = process.cwd(),
  metricsPath,
  spendPath,
  dryRun = false,
  fsLike = nodeFs,
  now = Date.now,
} = {}) {
  const fail = (errors) => ({ ok: false, written: false, cohorts: 0, skipped: [], errors });
  const mPath = resolve(metricsPath ?? join(root, DAILY_METRICS));
  const sPath = resolve(spendPath ?? join(root, UA_SPEND));
  const outPath = join(root, GROWTH_OBSERVATIONS);
  if (mPath.split(sep).includes("dry-run") || mPath.endsWith(".sample.csv"))
    return fail([`${mPath} is dry-run SAMPLE data, not measured metrics — refusing to join it.`]);
  if (!fsLike.existsSync(mPath))
    return fail([`no metrics at ${mPath} — run metrics-pull.mjs first.`]);
  if (!fsLike.existsSync(sPath))
    return fail([`no spend file at ${sPath} — author it against ui-schemas/ua-spend-schema.json.`]);
  let spend;
  try {
    spend = readJson(fsLike, sPath);
  } catch (e) {
    return fail([`spend file is not valid JSON: ${e.message}`]);
  }
  const spendSchema = readJson(fsLike, UA_SPEND_SCHEMA);
  const spendErrors = validateNode(spend, spendSchema, spendSchema, "", []);
  if (!spendErrors.length) spendErrors.push(...spendRuleErrors(spend));
  if (spendErrors.length) return fail(spendErrors.map((e) => `ua-spend: ${e}`));
  let existing = null;
  if (fsLike.existsSync(outPath))
    try {
      existing = readJson(fsLike, outPath);
    } catch (e) {
      return fail([`existing ${outPath} is not valid JSON: ${e.message}`]);
    }
  const today = isoDay(now());
  const metricsRows = parseCsv(fsLike.readFileSync(mPath, "utf8")).rows;
  const { cohorts, skipped } = buildCohorts({ metricsRows, spend, today });
  const observations = mergeObservations(existing, cohorts, today);
  const v = validateObservations(observations, readJson(fsLike, GROWTH_OBS_SCHEMA));
  if (!v.ok) return { ...fail(v.errors), skipped };
  const res = { ok: true, written: false, cohorts: cohorts.length, skipped, errors: [] };
  if (dryRun) return { ...res, observations };
  fsLike.mkdirSync(dirname(outPath), { recursive: true });
  fsLike.writeFileSync(outPath, `${JSON.stringify(observations, null, 2)}\n`);
  return { ...res, written: true, path: outPath, observations };
}

function main(argv) {
  const a = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${t} needs a value`);
      return v;
    };
    if (t === "--dry-run") a.dryRun = true;
    else if (t === "--metrics") a.metricsPath = val();
    else if (t === "--spend") a.spendPath = val();
    else if (t === "--project") a.root = resolve(val());
    else throw new Error(`unknown argument: ${t}`);
  }
  const res = runObserve(a);
  for (const s of res.skipped) console.log(`  skipped ${s.id}: ${s.reason}`);
  for (const e of res.errors) console.error(`growth-observe: ${e}`);
  if (!res.ok) return 1;
  if (a.dryRun) console.log(JSON.stringify(res.observations, null, 2));
  console.log(
    `growth-observe: ${res.cohorts} cohort(s) built${res.written ? `, wrote ${res.path}` : " (DRY-RUN, nothing written)"}`,
  );
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(`growth-observe: ${e.message}`);
    process.exit(1);
  }
}
