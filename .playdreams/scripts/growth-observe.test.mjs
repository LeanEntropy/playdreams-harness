import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildCohorts, mergeObservations, runObserve } from "./growth-observe.mjs";
import { GROWTH_OBS_SCHEMA, validateObservations } from "./growth-validate.mjs";
import { objectsToCsv } from "./lib/metrics-csv.mjs";
import { NORMALIZED_COLUMNS } from "./lib/metrics-normalize.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { GROWTH_OBSERVATIONS } from "./paths.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "growth-observe.mjs");
const TODAY = "2026-11-11";
const NOW = () => Date.parse(`${TODAY}T12:00:00Z`);
const OBS_SCHEMA = JSON.parse(readFileSync(GROWTH_OBS_SCHEMA, "utf8"));

const row = (date, source, metric, value, dk = "", dv = "") => ({
  date,
  source,
  metric,
  value: String(value),
  dimension_key: dk,
  dimension_value: dv,
});
const ch = (date, metric, value, group = "Paid Search") =>
  row(date, "ga4", metric, value, "channel_group", group);
const acq = (date, value, src = "google_ads") =>
  row(date, "play", "store_listing_acquisitions", value, "install_source", src);

const entry = (over = {}) => ({
  id: "gads-oct-step1",
  channel: "google-ads",
  platform: "android",
  dateRange: ["2026-10-01", "2026-10-02"],
  spendUsd: 100,
  installsFrom: "play",
  playTrafficSource: "google_ads",
  ga4ChannelGroup: "Paid Search",
  ...over,
});

// The worked example: 40 installs, cohorts of 100 and 300 users, d1 0.4/0.2, d7 0.2/0.1.
function goodRows() {
  return [
    row("2026-10-20", "ga4", "active_users", 500),
    acq("2026-10-01", 15),
    acq("2026-10-02", 25),
    acq("2026-10-02", 99, "organic"),
    acq("2026-10-03", 1000),
    ch("2026-10-01", "cohort_users", 100),
    ch("2026-10-01", "retention_d1", 0.4),
    ch("2026-10-01", "retention_d7", 0.2),
    ch("2026-10-02", "cohort_users", 300),
    ch("2026-10-02", "retention_d1", 0.2),
    ch("2026-10-02", "retention_d7", 0.1),
    ch("2026-10-02", "cohort_users", 9999, "Organic Search"),
    row("2026-10-01", "ga4", "cohort_users", 5000),
    row("2026-10-01", "ga4", "retention_d1", 0.9),
    row("2026-10-01", "ga4", "retention_d7", 0.9),
  ];
}

const one = (metricsRows, e = entry()) =>
  buildCohorts({ metricsRows, spend: { entries: [e] }, today: TODAY });

test("builds one cohort with weighted D1/D7 and CPI", () => {
  const { cohorts, skipped } = one(goodRows());
  assert.deepEqual(skipped, []);
  assert.equal(cohorts.length, 1);
  const c = cohorts[0];
  assert.equal(c.installs, 40);
  assert.equal(c.d1, 0.25);
  assert.equal(c.d7, 0.125);
  assert.equal(c.cpiUsd, 2.5);
  assert.equal(c.source, "direct");
  assert.equal(c.collectedAt, TODAY);
  assert.deepEqual(c.dateRange, ["2026-10-01", "2026-10-02"]);
  assert.match(c.note, /installs = Play store-listing acquisitions/);
});

test("skips installs zero", () => {
  const rows = goodRows().map((r) =>
    r.metric === "store_listing_acquisitions" ? { ...r, value: "0" } : r,
  );
  const { cohorts, skipped } = one(rows);
  assert.equal(cohorts.length, 0);
  assert.equal(skipped[0].reason, "installs zero");
});

test("skips no channel retention (blended rows only)", () => {
  const rows = goodRows().filter((r) => r.dimension_key !== "channel_group");
  const { cohorts, skipped } = one(rows);
  assert.equal(cohorts.length, 0);
  assert.equal(skipped[0].reason, "no channel retention");
});

test("skips d7 not mature", () => {
  const rows = goodRows().map((r) =>
    r.metric === "active_users" ? { ...r, date: "2026-10-05" } : r,
  );
  const { cohorts, skipped } = one(rows);
  assert.equal(cohorts.length, 0);
  assert.deepEqual(skipped, [{ id: "gads-oct-step1", reason: "d7 not mature" }]);
});

test("skips no installs data when Play has no rows for the traffic source", () => {
  const rows = goodRows().filter((r) => r.source !== "play");
  assert.equal(one(rows).skipped[0].reason, "no installs data");
});

test("skips incomplete retention when one populated date lacks D7", () => {
  const rows = [
    row("2026-11-10", "ga4", "active_users", 500),
    acq("2026-10-30", 20),
    ch("2026-10-30", "cohort_users", 100),
    ch("2026-10-30", "retention_d1", 0.4),
    ch("2026-10-30", "retention_d7", 0.2),
    ch("2026-10-31", "cohort_users", 80),
    ch("2026-10-31", "retention_d1", 0.3),
  ];
  const { cohorts, skipped } = one(rows, entry({ dateRange: ["2026-10-30", "2026-10-31"] }));
  assert.equal(cohorts.length, 0);
  assert.equal(skipped[0].reason, "incomplete retention");
});

test("manual installs path uses entry.installs", () => {
  const rows = goodRows().filter((r) => r.source !== "play");
  const e = entry({ installsFrom: "manual", installs: 50, playTrafficSource: undefined });
  const { cohorts } = one(rows, e);
  assert.equal(cohorts[0].installs, 50);
  assert.equal(cohorts[0].cpiUsd, 2);
  assert.doesNotMatch(cohorts[0].note ?? "", /store-listing/);
});

test("mergeObservations replaces by id and keeps other cohorts", () => {
  const a = { id: "a", channel: "x", spendUsd: 1, installs: 1, cpiUsd: 1, d1: 0.1, d7: 0.1 };
  const b = { ...a, id: "b" };
  const existing = { meta: { schemaVersion: 1, note: "keep" }, cohorts: [a, b] };
  const merged = mergeObservations(existing, [{ ...b, installs: 9 }], TODAY);
  assert.deepEqual(
    merged.cohorts.map((c) => [c.id, c.installs]),
    [
      ["a", 1],
      ["b", 9],
    ],
  );
  assert.equal(merged.meta.updatedAt, TODAY);
  assert.equal(merged.meta.note, "keep");
});

function project({
  spend = { entries: [entry()] },
  metricsRel = "metrics/daily-metrics.csv",
} = {}) {
  const root = makeTempDir("growth-observe-");
  const dani = join(root, ".playdreams", "var", "dani");
  const metricsPath = join(dani, metricsRel);
  const spendPath = join(dani, "ua-spend.json");
  mkdirSync(dirname(metricsPath), { recursive: true });
  writeFileSync(metricsPath, objectsToCsv(NORMALIZED_COLUMNS, goodRows()));
  writeFileSync(spendPath, JSON.stringify(spend));
  return { root, metricsPath, spendPath, obsPath: join(root, GROWTH_OBSERVATIONS) };
}

const cli = (args) =>
  spawnSync(process.execPath, [CLI, ...args], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });

test("refuses a sample file", () => {
  const p = project({ metricsRel: "metrics/dry-run/daily-metrics.sample.csv" });
  const r = runObserve({ root: p.root, metricsPath: p.metricsPath, now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.written, false);
  const res = cli(["--project", p.root, "--metrics", p.metricsPath]);
  assert.equal(res.status, 1, res.stderr);
  assert.equal(existsSync(p.obsPath), false);
});

test("runObserve writes only a schema-valid result", () => {
  const p = project();
  const r = runObserve({ root: p.root, now: NOW });
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.written, true);
  assert.equal(r.cohorts, 1);
  const obs = JSON.parse(readFileSync(p.obsPath, "utf8"));
  assert.equal(validateObservations(obs, OBS_SCHEMA).ok, true);

  const bad = project({ spend: { entries: [{ ...entry(), surprise: 1 }] } });
  const res = cli(["--project", bad.root]);
  assert.equal(res.status, 1, res.stdout);
  assert.equal(existsSync(bad.obsPath), false);
});

test("dry-run prints the cohorts and writes nothing", () => {
  const p = project();
  const r = runObserve({ root: p.root, dryRun: true, now: NOW });
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.written, false);
  assert.equal(r.cohorts, 1);
  assert.equal(existsSync(p.obsPath), false);
  const res = cli(["--project", p.root, "--dry-run"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /gads-oct-step1/);
  assert.equal(existsSync(p.obsPath), false);
});

test("written cohorts pass growth-validate", () => {
  const p = project();
  writeFileSync(
    p.obsPath,
    JSON.stringify({
      cohorts: [
        {
          id: "old",
          channel: "x",
          spendUsd: 1,
          installs: 1,
          cpiUsd: 1,
          d1: 0.1,
          d7: 0.1,
          collectedAt: "2026-10-01",
        },
      ],
    }),
  );
  assert.equal(runObserve({ root: p.root, now: NOW }).written, true);
  const obs = JSON.parse(readFileSync(p.obsPath, "utf8"));
  assert.deepEqual(
    obs.cohorts.map((c) => c.id),
    ["old", "gads-oct-step1"],
  );
  const v = validateObservations(obs, OBS_SCHEMA);
  assert.equal(v.ok, true, v.errors.join("; "));
});
