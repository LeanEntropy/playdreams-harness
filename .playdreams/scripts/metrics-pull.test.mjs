import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TOKEN_URL } from "./lib/google-auth.mjs";
import { parseCsv } from "./lib/metrics-csv.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { parseArgs, runPull } from "./metrics-pull.mjs";

const HEADER = "date,source,metric,value,dimension_key,dimension_value";
const DAY = 86_400_000;
const X = Date.UTC(2026, 10, 11, 12); // 2026-11-11 noon UTC
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

const dir = makeTempDir("metrics-pull-test-");
const saPath = join(dir, "sa-fixture.json");
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
writeFileSync(saPath, JSON.stringify({ client_email: "sa@x.iam", private_key: privateKey }));
const env = {
  GA4_PROPERTY_ID: "123",
  GA4_SERVICE_ACCOUNT_JSON: saPath,
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: saPath,
  PLAY_DEVELOPER_ID: "42",
  GOOGLE_PLAY_PACKAGE_NAME: "a.b",
  ADMOB_PUBLISHER_ID: "pub-1234567890123456",
  ADMOB_OAUTH_CLIENT_ID: "cid",
  ADMOB_OAUTH_CLIENT_SECRET: "cs",
  ADMOB_REFRESH_TOKEN: "rt",
};
let n = 0;
const freshOut = () => {
  const p = join(dir, `out-${n++}`);
  mkdirSync(p, { recursive: true });
  return p;
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
const utf16 = (t) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t, "utf16le")]);
const OV_HEADER =
  "Date,Package name,Daily Device Installs,Daily Device Uninstalls,Daily Device Upgrades,Total User Installs,Daily User Installs,Daily User Uninstalls,Active Device Installs,Install events,Update events,Uninstall events";
const ACTIVE = { 0: 100, 1: 40, 3: 30, 7: 25, 14: 15, 30: 8 };

// One fake for every Google endpoint the pull touches. `ga4` picks the GA4 failure mode.
function google({ ga4 = "ok", playInstalls = {} } = {}) {
  return async (url, init) => {
    const s = String(url);
    if (s === TOKEN_URL) return json({ access_token: "t", expires_in: 3600 });
    if (s.includes("admob.googleapis.com"))
      return json([{ header: { localizationSettings: { currencyCode: "USD" } } }, { footer: {} }]);
    if (s.includes("analyticsdata.googleapis.com")) {
      if (ga4 === "reject") throw new Error("network down");
      const body = JSON.parse(init.body);
      if (ga4 === "all500") return json({ error: { message: "internal" } }, 500);
      if (body.cohortSpec) {
        if (ga4 === "retention500") return json({ error: { message: "internal" } }, 500);
        const rows = [];
        for (const c of body.cohortSpec.cohorts)
          for (const [nth, active] of Object.entries(ACTIVE))
            rows.push({
              dimensionValues: [
                { value: c.name },
                { value: nth.padStart(4, "0") },
                { value: "Direct" },
              ],
              metricValues: [{ value: String(active) }, { value: "100" }],
            });
        return json({ rows });
      }
      if (body.dimensionFilter) return json({ rows: [] });
      if (body.metrics[0].name === "totalAdRevenue")
        return json({ error: { message: "no link" } }, 400);
      const d = body.dateRanges[0].endDate.replaceAll("-", "");
      return json({
        rows: [
          {
            dimensionValues: [{ value: d }],
            metricValues: [{ value: "9" }, { value: "7" }, { value: "3" }],
          },
        ],
      });
    }
    const u = new URL(s);
    if (u.searchParams.get("alt") === "media") {
      const name = decodeURIComponent(u.pathname.split("/o/")[1]);
      const lines = Object.entries(playInstalls).map(([d, v]) => `${d},a.b,0,0,0,0,${v},0,0,0,0,0`);
      return new Response(utf16(`${OV_HEADER}\n${lines.join("\n")}\n`), { headers: { n: name } });
    }
    const prefix = u.searchParams.get("prefix");
    if (prefix.startsWith("stats/installs/"))
      return json({ items: [{ name: `${prefix}_overview.csv` }] });
    return json({ items: [] });
  };
}
const rowsOf = (out) => parseCsv(readFileSync(join(out, "daily-metrics.csv"), "utf8")).rows;
const throwingFetch = async () => {
  throw new Error("no request allowed");
};

test("parseArgs defaults since=today-28 and until=yesterday in UTC", () => {
  const a = parseArgs(["--source", "all"], { now: () => Date.UTC(2026, 10, 11, 0, 30) });
  assert.equal(a.since, "2026-10-14");
  assert.equal(a.until, "2026-11-10");
  assert.equal(a.retentionSince, "2026-09-27");
  assert.deepEqual(a.sources, ["ga4", "play", "admob"]);
  assert.equal(a.dryRun, false);
  assert.throws(() => parseArgs(["--source", "nope"]), /--source/);
  assert.throws(() => parseArgs(["--source", "ga4", "--since", "2026-13-01"]), /--since/);
});

test("dry-run writes sample rows to the project tmp dir and makes no request", async () => {
  // The default dry-run location is inside the project (never OS temp); `root` is the test seam.
  const root = makeTempDir("metrics-pull-root-");
  const args = { ...parseArgs(["--source", "all", "--dry-run"], { now: () => X }), root };
  const res = await runPull({ args, env: {}, fetchFn: throwingFetch, now: () => X });
  const tmp = join(root, ".playdreams", "var", "tmp");
  const sample = join(tmp, "metrics-pull", "dry-run", "daily-metrics.sample.csv");
  assert.ok(res.written.includes(sample));
  assert.ok(res.written.every((p) => p.endsWith(".sample.csv")));
  assert.equal(readFileSync(sample, "utf8").split("\n")[0], HEADER);
  assert.ok(res.rows > 0);
  assert.deepEqual(res.failed, []);
});

test("dry-run with an explicit --out leaves the measured CSV byte-identical", async () => {
  const out = freshOut();
  const measured = `${HEADER}\n2026-11-01,play,installs,5,,\n`;
  writeFileSync(join(out, "daily-metrics.csv"), measured);
  const args = parseArgs(["--source", "all", "--dry-run", "--out", out], { now: () => X });
  await runPull({ args, env: {}, fetchFn: throwingFetch, now: () => X });
  assert.equal(readFileSync(join(out, "daily-metrics.csv"), "utf8"), measured);
  assert.ok(existsSync(join(out, "dry-run", "daily-metrics.sample.csv")));
  assert.ok(!existsSync(join(out, "ga4-raw.csv")));
});

test("all GA4 reports failing after a good token fails the source", async () => {
  const out = freshOut();
  const measured = `${HEADER}\n2026-11-01,ga4,sessions,9,,\n`;
  writeFileSync(join(out, "daily-metrics.csv"), measured);
  const args = parseArgs(["--source", "ga4", "--out", out], { now: () => X });
  const res = await runPull({ args, env, fetchFn: google({ ga4: "all500" }), now: () => X });
  assert.ok(res.failed.some((f) => f.source === "ga4"));
  assert.equal(res.exitCode, 2);
  assert.equal(readFileSync(join(out, "daily-metrics.csv"), "utf8"), measured);
});

test("a failed retention report fails ga4 but keeps the users rows", async () => {
  const out = freshOut();
  const args = parseArgs(["--source", "ga4", "--out", out], { now: () => X });
  const res = await runPull({ args, env, fetchFn: google({ ga4: "retention500" }), now: () => X });
  assert.equal(res.failed[0].source, "ga4");
  assert.match(res.failed[0].reason, /retention/);
  assert.equal(res.exitCode, 2);
  const rows = rowsOf(out);
  assert.ok(rows.some((r) => r.metric === "sessions"));
  assert.ok(!rows.some((r) => r.metric.startsWith("retention_")));
});

test("successive default pulls reach D30", async () => {
  const out = freshOut();
  for (const now of [X, X + 3 * DAY]) {
    const args = parseArgs(["--source", "ga4", "--out", out], { now: () => now });
    const res = await runPull({ args, env, fetchFn: google(), now: () => now });
    assert.deepEqual(res.failed, []);
  }
  const rows = rowsOf(out);
  const old = iso(X - 31 * DAY);
  const d30 = rows.filter((r) => r.date === old && r.metric === "retention_d30");
  assert.ok(d30.some((r) => r.dimension_key === "" && r.value === "0.08"));
  assert.ok(d30.some((r) => r.dimension_key === "channel_group" && r.dimension_value === "Direct"));
  const young = rows.filter((r) => r.date === iso(X - 10 * DAY) && r.dimension_key === "");
  const metrics = new Set(young.map((r) => r.metric));
  assert.ok(metrics.has("retention_d1") && metrics.has("retention_d7"));
  assert.ok(!metrics.has("retention_d14") && !metrics.has("retention_d30"));
});

test("re-pull upserts by natural key", async () => {
  const out = freshOut();
  writeFileSync(
    join(out, "daily-metrics.csv"),
    `${HEADER}\n2026-10-31,play,installs,4,,\n2026-11-01,play,installs,5,,\n`,
  );
  const args = parseArgs(
    ["--source", "play", "--since", "2026-11-01", "--until", "2026-11-01", "--out", out],
    { now: () => X },
  );
  const res = await runPull({
    args,
    env,
    fetchFn: google({ playInstalls: { "2026-11-01": 7 } }),
    now: () => X,
  });
  assert.equal(res.exitCode, 0);
  const installs = rowsOf(out).filter((r) => r.metric === "installs");
  assert.deepEqual(
    installs.map((r) => [r.date, r.value]),
    [
      ["2026-10-31", "4"],
      ["2026-11-01", "7"],
    ],
  );
});

test("one failing source exits 2 and still writes the others", async () => {
  const out = freshOut();
  const args = parseArgs(
    ["--source", "all", "--since", "2026-11-01", "--until", "2026-11-01", "--out", out],
    { now: () => X },
  );
  const res = await runPull({
    args,
    env,
    fetchFn: google({ ga4: "reject", playInstalls: { "2026-11-01": 7 } }),
    now: () => X,
  });
  assert.equal(res.failed[0].source, "ga4");
  assert.equal(res.failed.length, 1);
  assert.equal(res.exitCode, 2);
  assert.ok(rowsOf(out).some((r) => r.source === "play" && r.metric === "installs"));
});

test("a missing key fails the source naming the variable", async () => {
  const out = freshOut();
  const args = parseArgs(["--source", "ga4", "--out", out], { now: () => X });
  const res = await runPull({
    args,
    env: { GA4_SERVICE_ACCOUNT_JSON: saPath },
    fetchFn: throwingFetch,
    now: () => X,
  });
  assert.match(res.failed[0].reason, /GA4_PROPERTY_ID/);
  assert.equal(res.exitCode, 2);
});

test("CSV header is exact", async () => {
  const out = freshOut();
  const args = parseArgs(
    ["--source", "play", "--since", "2026-11-01", "--until", "2026-11-01", "--out", out],
    { now: () => X },
  );
  await runPull({
    args,
    env,
    fetchFn: google({ playInstalls: { "2026-11-01": 2 } }),
    now: () => X,
  });
  assert.equal(readFileSync(join(out, "daily-metrics.csv"), "utf8").split("\n")[0], HEADER);
});
