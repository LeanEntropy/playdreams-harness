import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TOKEN_URL } from "./google-auth.mjs";
import {
  decodeReportBuffer,
  fetchRaw,
  mapTrafficSource,
  monthsInRange,
  normalize,
  resolveConfig,
} from "./metrics-play.mjs";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const saFile = JSON.stringify({ client_email: "sa@x.iam", private_key: privateKey });
const readFileFn = () => saFile;
const env = {
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: "/fixture/sa.json",
  PLAY_DEVELOPER_ID: "42",
  GOOGLE_PLAY_PACKAGE_NAME: "a.b",
};
const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
const SP_HEADER =
  "Date,Package name,Traffic source,Search term,UTM source,UTM campaign,Store listing acquisitions,Store listing visitors,Store listing conversion rate";
const OV_HEADER =
  "Date,Package name,Daily Device Installs,Daily Device Uninstalls,Daily Device Upgrades,Total User Installs,Daily User Installs,Daily User Uninstalls,Active Device Installs,Install events,Update events,Uninstall events";

// A fake GCS bucket: `objects` maps name -> text. The listing IGNORES the prefix on purpose so the
// adapter's own package filter is what is under test.
function gcs(objects, { listAll = false } = {}) {
  const calls = { lists: [], downloads: [] };
  const fetchFn = async (url) => {
    const u = new URL(String(url));
    if (String(url) === TOKEN_URL) return new Response(JSON.stringify({ access_token: "t" }));
    if (u.searchParams.get("alt") === "media") {
      const name = decodeURIComponent(u.pathname.split("/o/")[1]);
      calls.downloads.push(name);
      return new Response(utf16(objects[name]));
    }
    const prefix = u.searchParams.get("prefix");
    calls.lists.push(prefix);
    const names = Object.keys(objects).filter((n) => listAll || n.startsWith(prefix));
    return new Response(JSON.stringify({ items: names.map((name) => ({ name })) }));
  };
  return { fetchFn, calls };
}

test("decodeReportBuffer decodes UTF-16LE with BOM", () => {
  const buf = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from("Date,Package name\n", "utf16le"),
  ]);
  assert.ok(decodeReportBuffer(buf).startsWith("Date,"));
});

test("resolveConfig throws naming PLAY_DEVELOPER_ID when neither it nor PLAY_STATS_BUCKET is set", () => {
  assert.throws(() => resolveConfig({ GOOGLE_PLAY_PACKAGE_NAME: "a.b" }), /PLAY_DEVELOPER_ID/);
});

test("resolveConfig throws naming GOOGLE_PLAY_PACKAGE_NAME when unset", () => {
  assert.throws(() => resolveConfig({ PLAY_DEVELOPER_ID: "1" }), /GOOGLE_PLAY_PACKAGE_NAME/);
});

test("resolveConfig has no built-in developer id or package", () => {
  const c = resolveConfig({ PLAY_DEVELOPER_ID: "1", GOOGLE_PLAY_PACKAGE_NAME: "a.b" });
  assert.equal(c.bucket, "pubsite_prod_1");
  assert.equal(c.packageName, "a.b");
  assert.equal(
    resolveConfig({ PLAY_STATS_BUCKET: "bkt", GOOGLE_PLAY_PACKAGE_NAME: "a.b" }).bucket,
    "bkt",
  );
  const src = readFileSync(new URL("./metrics-play.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\d{19}/);
});

test("monthsInRange spans a year boundary", () => {
  assert.deepEqual(monthsInRange("2025-11-20", "2026-01-03"), ["202511", "202512", "202601"]);
});

test("mapTrafficSource buckets paid before organic", () => {
  assert.equal(mapTrafficSource("Google Ads / AC"), "google_ads");
  assert.equal(mapTrafficSource("Google Play (organic)"), "organic");
  assert.equal(mapTrafficSource("Third-party referrers"), "third_party");
  assert.equal(mapTrafficSource(""), "unknown");
});

test("normalize maps traffic sources and computes conversion", () => {
  const sp = (src, metric, value) => ({
    date: "2026-11-01",
    report: "store_performance",
    dimension: "traffic_source",
    dimension_value: src,
    metric,
    value,
  });
  const rows = normalize([
    sp("Google Play (organic)", "store_listing_visitors", "60"),
    sp("Google Play (organic)", "store_listing_acquisitions", "12"),
    sp("Google Ads / AC", "store_listing_visitors", "40"),
    sp("Google Ads / AC", "store_listing_acquisitions", "8"),
  ]);
  const acq = rows.filter((r) => r.metric === "store_listing_acquisitions");
  assert.equal(acq.find((r) => r.dimension_key === "").value, 20);
  assert.deepEqual(
    acq
      .filter((r) => r.dimension_key === "install_source")
      .map((r) => [r.dimension_value, r.value]),
    [
      ["google_ads", 8],
      ["organic", 12],
    ],
  );
  assert.equal(rows.find((r) => r.metric === "store_listing_views").value, 100);
  assert.equal(rows.find((r) => r.metric === "store_listing_conversion").value, 0.2);
  assert.equal(rows.filter((r) => r.metric === "installs").length, 0);
});

test("normalize reads installs from the installs overview", () => {
  const rows = normalize([
    {
      date: "2026-11-01",
      report: "installs",
      dimension: "",
      dimension_value: "",
      metric: "daily_user_installs",
      value: "33",
    },
  ]);
  assert.deepEqual(rows, [
    {
      date: "2026-11-01",
      source: "play",
      metric: "installs",
      value: 33,
      dimension_key: "",
      dimension_value: "",
    },
  ]);
});

test("fetchRaw lists only this package's objects", async () => {
  const objects = {
    "stats/store_performance/store_performance_a.b_202611_traffic_source.csv": `${SP_HEADER}\n2026-11-01,a.b,Google Ads / AC,,,,5,50,0.1\n`,
    "stats/store_performance/store_performance_a.b.c_202611_traffic_source.csv": `${SP_HEADER}\n2026-11-01,a.b.c,Google Ads / AC,,,,9,90,0.1\n`,
    "stats/store_performance/store_performance_a.b_202611_country.csv": `${SP_HEADER}\n`,
    "stats/installs/installs_a.b_202611_overview.csv": `${OV_HEADER}\n2026-11-01,a.b,1,0,0,10,7,0,10,1,0,0\n`,
    "stats/installs/installs_z.z_202611_overview.csv": `${OV_HEADER}\n2026-11-01,z.z,1,0,0,10,99,0,10,1,0,0\n`,
  };
  const { fetchFn, calls } = gcs(objects, { listAll: true });
  const res = await fetchRaw({
    since: "2026-11-01",
    until: "2026-11-01",
    env,
    fetchFn,
    readFileFn,
  });
  assert.deepEqual(calls.downloads.sort(), [
    "stats/installs/installs_a.b_202611_overview.csv",
    "stats/store_performance/store_performance_a.b_202611_traffic_source.csv",
  ]);
  assert.deepEqual(res.failedReports, []);
  const rows = normalize(res.raw);
  assert.equal(rows.find((r) => r.metric === "installs").value, 7);
  assert.equal(
    rows.find((r) => r.metric === "store_listing_acquisitions" && r.dimension_key === "").value,
    5,
  );
});

test("fetchRaw lists stats/store_performance objects for each month and notes a missing month", async () => {
  const objects = {
    "stats/store_performance/store_performance_a.b_202610_traffic_source.csv": `${SP_HEADER}\n2026-10-31,a.b,Google Play (organic),,,,3,30,0.1\n`,
    "stats/installs/installs_a.b_202610_overview.csv": `${OV_HEADER}\n`,
  };
  const { fetchFn, calls } = gcs(objects);
  const res = await fetchRaw({
    since: "2026-10-30",
    until: "2026-11-02",
    env,
    fetchFn,
    readFileFn,
  });
  assert.ok(calls.lists.includes("stats/store_performance/store_performance_a.b_202610"));
  assert.ok(calls.lists.includes("stats/store_performance/store_performance_a.b_202611"));
  assert.ok(calls.lists.includes("stats/installs/installs_a.b_202611"));
  assert.ok(res.notes.some((n) => /store_performance/.test(n) && /202611/.test(n)));
  assert.deepEqual(res.failedReports, []);
});

test("a bucket listing error fails the report, not the whole adapter", async () => {
  const fetchFn = async (url) => {
    if (String(url) === TOKEN_URL) return new Response(JSON.stringify({ access_token: "t" }));
    return new Response("forbidden", { status: 403 });
  };
  const res = await fetchRaw({
    since: "2026-11-01",
    until: "2026-11-01",
    env,
    fetchFn,
    readFileFn,
  });
  assert.deepEqual(res.failedReports.sort(), ["installs", "store_performance"]);
  assert.deepEqual(res.raw, []);
});
