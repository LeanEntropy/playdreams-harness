import assert from "node:assert/strict";
import { test } from "node:test";
import { TOKEN_URL } from "./google-auth.mjs";
import {
  accountName,
  fetchRaw,
  MANDATORY_REPORTS,
  normalize,
  parseReport,
  REQUIRED_ENV,
  reportSpec,
} from "./metrics-admob.mjs";
import { mergeRows, rowKey } from "./metrics-normalize.mjs";

const env = {
  ADMOB_PUBLISHER_ID: "pub-1234567890123456",
  ADMOB_OAUTH_CLIENT_ID: "cid",
  ADMOB_OAUTH_CLIENT_SECRET: "csecret",
  ADMOB_REFRESH_TOKEN: "rt",
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
const header = (currency = "USD") => ({
  header: { localizationSettings: { currencyCode: currency, languageCode: "en-US" } },
});
const footer = (n) => ({ footer: { matchingRowCount: String(n) } });
const earnRow = (date, micros, dims = {}) => ({
  row: {
    dimensionValues: { DATE: { value: date }, ...dims },
    metricValues: { ESTIMATED_EARNINGS: { microsValue: String(micros) } },
  },
});
const appFmt = (app, fmt) => ({
  APP: { value: app, displayLabel: `label ${app}` },
  FORMAT: { value: fmt },
});

test("REQUIRED_ENV and MANDATORY_REPORTS are the four ADMOB keys and both reports", () => {
  assert.deepEqual(REQUIRED_ENV, [
    "ADMOB_PUBLISHER_ID",
    "ADMOB_OAUTH_CLIENT_ID",
    "ADMOB_OAUTH_CLIENT_SECRET",
    "ADMOB_REFRESH_TOKEN",
  ]);
  assert.deepEqual(MANDATORY_REPORTS, ["total", "breakdown"]);
});

test("accountName accepts pub- and ca-app-pub- forms", () => {
  assert.equal(accountName("pub-1234567890123456"), "accounts/pub-1234567890123456");
  assert.equal(accountName("ca-app-pub-1234567890123456"), "accounts/pub-1234567890123456");
  assert.throws(() => accountName("abc"), /ADMOB_PUBLISHER_ID/);
});

test("reportSpec splits dates into year/month/day", () => {
  const s = reportSpec({ since: "2026-10-05", until: "2026-11-10" });
  assert.deepEqual(s.dateRange, {
    startDate: { year: 2026, month: 10, day: 5 },
    endDate: { year: 2026, month: 11, day: 10 },
  });
});

test("reportSpec asks for USD and the requested dimensions", () => {
  const total = reportSpec({ since: "2026-11-01", until: "2026-11-02" });
  const breakdown = reportSpec({ since: "2026-11-01", until: "2026-11-02", report: "breakdown" });
  assert.deepEqual(total.dimensions, ["DATE"]);
  assert.deepEqual(breakdown.dimensions, ["DATE", "APP", "FORMAT"]);
  assert.equal(total.localizationSettings.currencyCode, "USD");
  assert.equal(breakdown.localizationSettings.currencyCode, "USD");
  for (const m of ["ESTIMATED_EARNINGS", "IMPRESSIONS", "MATCH_RATE", "IMPRESSION_RPM"])
    assert.ok(total.metrics.includes(m));
});

test("normalize converts micros", () => {
  const raw = parseReport("total", [header(), earnRow("20261101", "2500000"), footer(1)]);
  const rows = normalize(raw);
  assert.deepEqual(rows, [
    {
      date: "2026-11-01",
      source: "admob",
      metric: "ad_revenue",
      value: 2.5,
      dimension_key: "",
      dimension_value: "",
    },
  ]);
});

test("two formats and two apps on one date keep distinct keys and exact totals", () => {
  const d = "20261101";
  const breakdown = parseReport("breakdown", [
    header(),
    earnRow(d, 2500000, appFmt("ca-app-pub-1~A", "Banner")),
    earnRow(d, 7500000, appFmt("ca-app-pub-1~A", "Rewarded")),
    earnRow(d, 1000000, appFmt("ca-app-pub-1~B", "Banner")),
    footer(3),
  ]);
  const total = parseReport("total", [header(), earnRow(d, 11000000), footer(1)]);
  const rows = mergeRows([], normalize([...breakdown, ...total])).filter(
    (r) => r.metric === "ad_revenue",
  );
  assert.equal(rows.length, 4);
  assert.equal(new Set(rows.map(rowKey)).size, 4);
  const tot = rows.find((r) => r.dimension_key === "");
  assert.equal(tot.value, 11);
  const a = rows.find((r) => r.dimension_value === "ca-app-pub-1~A|Rewarded");
  assert.equal(a.dimension_key, "app_format");
  assert.equal(a.value, 7.5);
});

test("normalize maps MATCH_RATE to ad_fill_rate and IMPRESSION_RPM to ad_ecpm", () => {
  const raw = parseReport("total", [
    header(),
    {
      row: {
        dimensionValues: { DATE: { value: "20261102" } },
        metricValues: {
          IMPRESSIONS: { integerValue: "1200" },
          AD_REQUESTS: { integerValue: 1500 },
          MATCHED_REQUESTS: { integerValue: "1350" },
          MATCH_RATE: { doubleValue: 0.9 },
          IMPRESSION_RPM: { microsValue: "4250000" },
        },
      },
    },
    footer(1),
  ]);
  const by = Object.fromEntries(normalize(raw).map((r) => [r.metric, r.value]));
  assert.equal(by.ad_fill_rate, 0.9);
  assert.equal(by.ad_ecpm, 4.25);
  assert.equal(by.ad_impressions, 1200);
  assert.equal(by.ad_requests, 1500);
  assert.equal(by.ad_matched_requests, 1350);
  // An RPM that arrives as a plain double is already in currency units.
  const dbl = parseReport("total", [
    header(),
    {
      row: {
        dimensionValues: { DATE: { value: "20261102" } },
        metricValues: { IMPRESSION_RPM: { doubleValue: 3.5 } },
      },
    },
  ]);
  assert.equal(normalize(dbl)[0].value, 3.5);
});

function admobFake({ currency = "USD", breakdownStatus = 200 } = {}) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url) === TOKEN_URL) return json({ access_token: "at", expires_in: 3600 });
    const spec = JSON.parse(init.body).reportSpec;
    if (spec.dimensions.length > 1) {
      if (breakdownStatus !== 200) return json({ error: { message: "boom" } }, breakdownStatus);
      return json([
        header(currency),
        earnRow("20261101", 1000000, appFmt("ca-app-pub-1~A", "Banner")),
        footer(1),
      ]);
    }
    return json([header(currency), earnRow("20261101", 1000000), footer(1)]);
  };
  return { fetchFn, calls };
}

test("fetchRaw posts both reports to the account's networkReport:generate", async () => {
  const { fetchFn, calls } = admobFake();
  const res = await fetchRaw({ since: "2026-11-01", until: "2026-11-01", env, fetchFn });
  const reports = calls.filter((c) => c.url !== TOKEN_URL);
  assert.equal(reports.length, 2);
  for (const c of reports) {
    assert.equal(
      c.url,
      "https://admob.googleapis.com/v1/accounts/pub-1234567890123456/networkReport:generate",
    );
    assert.equal(c.init.headers.authorization, "Bearer at");
  }
  assert.deepEqual(res.failedReports, []);
  assert.equal(normalize(res.raw).length, 2);
});

test("a failed breakdown report lands in failedReports and keeps the total", async () => {
  const { fetchFn } = admobFake({ breakdownStatus: 500 });
  const res = await fetchRaw({ since: "2026-11-01", until: "2026-11-01", env, fetchFn });
  assert.deepEqual(res.failedReports, ["breakdown"]);
  assert.ok(res.raw.every((r) => r.report === "total"));
});

test("a non-USD header currency fails the source", async () => {
  const { fetchFn } = admobFake({ currency: "EUR" });
  await assert.rejects(
    () => fetchRaw({ since: "2026-11-01", until: "2026-11-01", env, fetchFn }),
    /EUR.*USD|USD.*EUR/,
  );
});

test("fetchRaw refuses before any request when a REQUIRED_ENV key is missing", async () => {
  const fetchFn = async () => {
    throw new Error("no request allowed");
  };
  for (const key of REQUIRED_ENV) {
    const partial = { ...env };
    delete partial[key];
    await assert.rejects(
      () => fetchRaw({ since: "2026-11-01", until: "2026-11-01", env: partial, fetchFn }),
      (e) => e.message.includes(key) && !e.message.includes("no request allowed"),
    );
  }
});
