// AdMob adapter — MEASURED monetisation (earnings, impressions, requests, fill, eCPM) from the AdMob
// API v1 network report, with a user-consented OAuth refresh token (lib/google-oauth-user.mjs).
//
// Docs: https://developers.google.com/admob/api/reference/rest/v1/accounts.networkReport/generate
//   POST https://admob.googleapis.com/v1/accounts/pub-<id>/networkReport:generate {reportSpec}
//   scope https://www.googleapis.com/auth/admob.readonly (granted at the one-time owner consent)
//   dateRange {year,month,day}; localizationSettings.currencyCode "USD"; the response is a JSON array
//   [{header}, {row}…, {footer}], rows grouped by the FULL requested dimension set (no implicit
//   totals); DATE values are YYYYMMDD; ESTIMATED_EARNINGS arrives as {microsValue}.
// LIVE CHECK PENDING (no AdMob credentials yet): the integerValue/doubleValue field names and the
// field IMPRESSION_RPM arrives in. metricValue() reads them defensively: microsValue / 1e6 when
// present, else doubleValue, else integerValue (a string or a number).
//
// Two reports per pull, each at its own grain — a rate is never averaged across rows:
//   total      [DATE]              -> rows with empty dimensions
//   breakdown  [DATE, APP, FORMAT] -> dimension_key "app_format", value "<APP value>|<FORMAT>"
// A header currency other than USD fails the whole source. Rows are monetisation, not cohort revenue.
import { missingKeyMessage } from "./env-keys.mjs";
import { refreshAccessToken } from "./google-oauth-user.mjs";
import { metricRow } from "./metrics-normalize.mjs";

export const id = "admob";
export const REQUIRED_ENV = [
  "ADMOB_PUBLISHER_ID",
  "ADMOB_OAUTH_CLIENT_ID",
  "ADMOB_OAUTH_CLIENT_SECRET",
  "ADMOB_REFRESH_TOKEN",
];
export const MANDATORY_REPORTS = ["total", "breakdown"];
export const SCOPE = "https://www.googleapis.com/auth/admob.readonly";

const API = "https://admob.googleapis.com/v1";
const REPORT_DIMENSIONS = { total: ["DATE"], breakdown: ["DATE", "APP", "FORMAT"] };
const MAP = {
  ESTIMATED_EARNINGS: "ad_revenue",
  IMPRESSIONS: "ad_impressions",
  AD_REQUESTS: "ad_requests",
  MATCHED_REQUESTS: "ad_matched_requests",
  MATCH_RATE: "ad_fill_rate",
  IMPRESSION_RPM: "ad_ecpm",
};
const DIM_KEY = "app_format";

const blank = (v) => v === undefined || v === null || String(v).trim() === "";
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const ymd = (s) => (/^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s);
const ymdParts = (iso) => ({
  year: Number(iso.slice(0, 4)),
  month: Number(iso.slice(5, 7)),
  day: Number(iso.slice(8, 10)),
});

export function accountName(publisherId) {
  const m = /^(?:ca-app-)?pub-(\d{16})$/.exec(String(publisherId ?? "").trim());
  if (!m) throw new Error("ADMOB_PUBLISHER_ID must be pub-<16 digits> (or ca-app-pub-<16 digits>)");
  return `accounts/pub-${m[1]}`;
}

export function reportSpec({ since, until, report = "total" }) {
  const dimensions = REPORT_DIMENSIONS[report];
  if (!dimensions) throw new Error(`unknown AdMob report "${report}"`);
  return {
    dateRange: { startDate: ymdParts(since), endDate: ymdParts(until) },
    dimensions: [...dimensions],
    metrics: Object.keys(MAP),
    localizationSettings: { currencyCode: "USD", languageCode: "en-US" },
  };
}

// One MetricValue -> { unit, value } in API units; null when it holds no number.
function metricValue(mv) {
  if (!mv || typeof mv !== "object") return null;
  for (const [field, unit] of [
    ["microsValue", "micros"],
    ["doubleValue", "double"],
    ["integerValue", "integer"],
  ]) {
    if (mv[field] === undefined || mv[field] === null) continue;
    const n = Number(mv[field]);
    if (Number.isFinite(n)) return { unit, value: n };
  }
  return null;
}

// The header's currency, or "" when the response carries none.
export function reportCurrency(items) {
  for (const it of Array.isArray(items) ? items : [])
    if (it?.header) return String(it.header.localizationSettings?.currencyCode ?? "");
  return "";
}

// A generate response -> raw rows. The raw metric keeps its unit ("ESTIMATED_EARNINGS.micros").
export function parseReport(report, items) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    const row = it?.row;
    if (!row) continue;
    const dv = row.dimensionValues ?? {};
    const date = ymd(String(dv.DATE?.value ?? ""));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const breakdown = report === "breakdown";
    const dimVal = breakdown ? `${dv.APP?.value ?? ""}|${dv.FORMAT?.value ?? ""}` : "";
    for (const [name, mv] of Object.entries(row.metricValues ?? {})) {
      if (!MAP[name]) continue;
      const v = metricValue(mv);
      if (!v) continue;
      out.push({
        date,
        report,
        dimension: breakdown ? DIM_KEY : "",
        dimension_value: dimVal,
        metric: `${name}.${v.unit}`,
        value: String(v.value),
      });
    }
  }
  return out;
}

async function generate(fetchFn, account, token, spec) {
  const res = await fetchFn(`${API}/${account}/networkReport:generate`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ reportSpec: spec }),
  });
  let json = null;
  try {
    json = JSON.parse(await res.text());
  } catch {
    /* reported by status / shape */
  }
  if (!res.ok) {
    const err = Array.isArray(json) ? json[0]?.error : json?.error;
    throw new Error(`HTTP ${res.status}: ${String(err?.message ?? "").slice(0, 200)}`);
  }
  if (!Array.isArray(json)) throw new Error("unexpected response shape (expected a JSON array)");
  return json;
}

export async function fetchRaw({ since, until, env, fetchFn = fetch, now = Date.now, root }) {
  for (const key of REQUIRED_ENV)
    if (blank(env[key])) throw new Error(missingKeyMessage(key, { root }));
  const account = accountName(env.ADMOB_PUBLISHER_ID);
  const { accessToken } = await refreshAccessToken({
    clientId: String(env.ADMOB_OAUTH_CLIENT_ID).trim(),
    clientSecret: String(env.ADMOB_OAUTH_CLIENT_SECRET).trim(),
    refreshToken: String(env.ADMOB_REFRESH_TOKEN).trim(),
    fetchFn,
    now,
  });
  const raw = [];
  const notes = [`${account}, ${since}..${until}, USD`];
  const failedReports = [];
  for (const report of MANDATORY_REPORTS) {
    let items;
    try {
      items = await generate(fetchFn, account, accessToken, reportSpec({ since, until, report }));
    } catch (e) {
      failedReports.push(report);
      notes.push(`${report} report failed: ${e.message}`);
      continue;
    }
    const currency = reportCurrency(items);
    if (currency !== "USD")
      throw new Error(`AdMob ${report} report is in "${currency || "no currency"}", not USD`);
    const rows = parseReport(report, items);
    raw.push(...rows);
    notes.push(`${report}: ${rows.length} raw row(s)`);
  }
  return { raw, notes, failedReports };
}

// Deterministic sample rows for --dry-run: no network.
export function sampleRaw({ since, until }) {
  const items = [];
  for (const d of new Set([since, until])) {
    const DATE = { value: d.replaceAll("-", "") };
    const m = (earn, imp) => ({
      ESTIMATED_EARNINGS: { microsValue: String(earn) },
      IMPRESSIONS: { integerValue: String(imp) },
      AD_REQUESTS: { integerValue: String(imp + 100) },
      MATCHED_REQUESTS: { integerValue: String(imp + 50) },
      MATCH_RATE: { doubleValue: 0.95 },
      IMPRESSION_RPM: { doubleValue: r6(earn / 1e6 / (imp / 1000)) },
    });
    items.push({ report: "total", row: { dimensionValues: { DATE }, metricValues: m(9e6, 3000) } });
    for (const [fmt, earn, imp] of [
      ["Banner", 2e6, 2000],
      ["Rewarded", 7e6, 1000],
    ])
      items.push({
        report: "breakdown",
        row: {
          dimensionValues: { DATE, APP: { value: "ca-app-pub-0~sample" }, FORMAT: { value: fmt } },
          metricValues: m(earn, imp),
        },
      });
  }
  return MANDATORY_REPORTS.flatMap((rep) =>
    parseReport(
      rep,
      items.filter((i) => i.report === rep),
    ),
  );
}

// Raw rows -> canonical rows: micros / 1e6, doubles and integers as given.
export function normalize(raw) {
  const out = [];
  for (const r of raw) {
    const [name, unit] = String(r.metric).split(".");
    const metric = MAP[name];
    if (!metric) continue;
    const n = Number(r.value);
    if (!Number.isFinite(n)) continue;
    const value = r6(unit === "micros" ? n / 1e6 : n);
    out.push(metricRow(r.date, id, metric, value, r.dimension ?? "", r.dimension_value ?? ""));
  }
  return out;
}
