// GA4 adapter — on-device engagement and retention, via the GA4 Data API `runReport` with a
// service-account token (lib/google-auth.mjs). Config: GA4_PROPERTY_ID (the numeric property id) and
// GA4_SERVICE_ACCOUNT_JSON (a PATH to the key file; the account needs Viewer on the property). No
// fallback to any other credential: a missing variable fails before a request, naming it.
//
// Reports: users (sessions, active_users, new_users), events (first_open only), retention (one DAILY
// cohort per date in [retentionSince, until], offsets 0..30, broken down by
// firstUserDefaultChannelGroup in the SAME request), ad (estimated ad revenue — best-effort).
// A failed report yields no rows and lands in `failedReports`; the CLI fails the source when it is
// one of MANDATORY_REPORTS. Retention offsets that have not matured (cohortDate + N > until) are
// dropped, so a young cohort never reports a D30 of zero.
import { missingKeyMessage } from "./env-keys.mjs";
import { getServiceAccountToken } from "./google-auth.mjs";
import { metricRow } from "./metrics-normalize.mjs";

export const id = "ga4";
export const REQUIRED_ENV = ["GA4_PROPERTY_ID", "GA4_SERVICE_ACCOUNT_JSON"];
export const MANDATORY_REPORTS = ["users", "events", "retention"];

const SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const API = "https://analyticsdata.googleapis.com/v1beta/properties";
const FUNNEL_EVENTS = ["first_open"];
const USER_METRICS = { sessions: "sessions", activeUsers: "active_users", newUsers: "new_users" };
const RETENTION_DAYS = {
  1: "retention_d1",
  3: "retention_d3",
  7: "retention_d7",
  14: "retention_d14",
  30: "retention_d30",
};
const END_OFFSET = 30;
const CHANNEL_KEY = "channel_group";
const RET_DIM = "cohortNthDay|channel_group";

const ymd = (s) => (/^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s);
const r4 = (x) => Math.round(x * 10000) / 10000;
export const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const blank = (v) => v === undefined || v === null || String(v).trim() === "";
// One raw row, positional in RAW_COLUMNS order.
const rawRow = (date, report, dimension, dimension_value, metric, value) => ({
  date,
  report,
  dimension,
  dimension_value,
  metric,
  value,
});

function requireEnv(env, root) {
  for (const key of REQUIRED_ENV)
    if (blank(env[key])) throw new Error(missingKeyMessage(key, { root }));
}

async function runReport(fetchFn, propertyId, token, body) {
  const res = await fetchFn(`${API}/${propertyId}:runReport`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* reported by status */
  }
  if (!res.ok)
    throw new Error(`HTTP ${res.status}: ${String(json.error?.message ?? "").slice(0, 200)}`);
  return json;
}

async function fetchEvents(call, since, until) {
  const rep = await call({
    dateRanges: [{ startDate: since, endDate: until }],
    dimensions: [{ name: "date" }, { name: "eventName" }],
    metrics: [{ name: "eventCount" }],
    dimensionFilter: {
      filter: { fieldName: "eventName", inListFilter: { values: FUNNEL_EVENTS } },
    },
  });
  return (rep.rows ?? []).map((row) => {
    const [date, eventName] = row.dimensionValues.map((v) => v.value);
    return rawRow(
      ymd(date),
      "events",
      "eventName",
      eventName,
      "eventCount",
      row.metricValues[0].value,
    );
  });
}

async function fetchUsers(call, since, until) {
  const names = Object.keys(USER_METRICS);
  const rep = await call({
    dateRanges: [{ startDate: since, endDate: until }],
    dimensions: [{ name: "date" }],
    metrics: names.map((name) => ({ name })),
  });
  const out = [];
  for (const row of rep.rows ?? []) {
    const date = ymd(row.dimensionValues[0].value);
    names.forEach((metric, i) => {
      const value = row.metricValues[i]?.value;
      if (value !== undefined) out.push(rawRow(date, "users", "", "", metric, value));
    });
  }
  return out;
}

async function fetchRetention(call, retentionSince, until) {
  const cohorts = [];
  for (let d = retentionSince; d <= until; d = addDays(d, 1))
    cohorts.push({
      name: `d_${d}`,
      dimension: "firstSessionDate",
      dateRange: { startDate: d, endDate: d },
    });
  const rep = await call({
    dimensions: [
      { name: "cohort" },
      { name: "cohortNthDay" },
      { name: "firstUserDefaultChannelGroup" },
    ],
    metrics: [{ name: "cohortActiveUsers" }, { name: "cohortTotalUsers" }],
    cohortSpec: {
      cohorts,
      cohortsRange: { granularity: "DAILY", startOffset: 0, endOffset: END_OFFSET },
    },
  });
  const out = [];
  for (const row of rep.rows ?? []) {
    const [cohort, nthRaw, channel] = row.dimensionValues.map((v) => v.value);
    const date = cohort.startsWith("d_") ? cohort.slice(2) : cohort;
    const nth = Number(nthRaw);
    if (nth !== 0 && !RETENTION_DAYS[nth]) continue;
    if (addDays(date, nth) > until) continue; // unmatured offset: no row, never a zero
    const [active, total] = row.metricValues.map((m) => m.value);
    const dv = `${nthRaw}|${channel ?? ""}`;
    out.push(rawRow(date, "retention", RET_DIM, dv, "cohortActiveUsers", active));
    out.push(rawRow(date, "retention", RET_DIM, dv, "cohortTotalUsers", total));
  }
  return out;
}

// Estimated ad revenue in the property's reporting currency (carried on the row). Best-effort: the
// Data API rejects these metrics when no AdMob link exists.
async function fetchAdRevenue(call, since, until) {
  const rep = await call({
    dateRanges: [{ startDate: since, endDate: until }],
    dimensions: [{ name: "date" }],
    metrics: [{ name: "totalAdRevenue" }, { name: "publisherAdImpressions" }],
  });
  const currency = rep.metadata?.currencyCode ?? "";
  const out = [];
  for (const row of rep.rows ?? []) {
    const date = ymd(row.dimensionValues[0].value);
    const [rev, imp] = row.metricValues.map((m) => m.value);
    out.push(rawRow(date, "ad", "currency", currency, "totalAdRevenue", rev));
    out.push(rawRow(date, "ad", "", "", "publisherAdImpressions", imp));
  }
  return out;
}

export async function fetchRaw({
  since,
  until,
  retentionSince = since,
  env,
  fetchFn = fetch,
  now = Date.now,
  readFileFn,
  root,
}) {
  requireEnv(env, root);
  const propertyId = String(env.GA4_PROPERTY_ID).trim();
  const { accessToken } = await getServiceAccountToken({
    saPath: String(env.GA4_SERVICE_ACCOUNT_JSON).trim(),
    scope: SCOPE,
    fetchFn,
    now,
    readFileFn,
    envVar: "GA4_SERVICE_ACCOUNT_JSON",
  });
  const call = (body) => runReport(fetchFn, propertyId, accessToken, body);
  const raw = [];
  const notes = [
    `property ${propertyId}: ${since}..${until}, retention cohorts ${retentionSince}..${until}`,
  ];
  const failedReports = [];
  const reports = [
    ["events", () => fetchEvents(call, since, until)],
    ["users", () => fetchUsers(call, since, until)],
    ["retention", () => fetchRetention(call, retentionSince, until)],
    ["ad", () => fetchAdRevenue(call, since, until)],
  ];
  for (const [name, run] of reports) {
    try {
      const rows = await run();
      raw.push(...rows);
      notes.push(`${name}: ${rows.length} raw row(s)`);
    } catch (e) {
      failedReports.push(name);
      const kind = MANDATORY_REPORTS.includes(name) ? "failed" : "unavailable (best-effort)";
      notes.push(`${name} report ${kind}: ${e.message}`);
    }
  }
  return { raw, notes, failedReports };
}

// Deterministic sample rows for --dry-run: no network, clearly synthetic small numbers.
export function sampleRaw({ since, until }) {
  const raw = [];
  [...new Set([since, until])].forEach((date, i) => {
    const base = 100 + i * 10;
    raw.push(rawRow(date, "users", "", "", "sessions", String(base * 3)));
    raw.push(rawRow(date, "users", "", "", "activeUsers", String(base * 2)));
    raw.push(rawRow(date, "users", "", "", "newUsers", String(base)));
    raw.push(rawRow(date, "events", "eventName", "first_open", "eventCount", String(base)));
  });
  const active = { 0: 100, 1: 38, 3: 26, 7: 14, 14: 9, 30: 5 };
  for (const channel of ["Organic Search", "Paid Search"])
    for (const [nth, a] of Object.entries(active)) {
      const dv = `${nth.padStart(4, "0")}|${channel}`;
      raw.push(rawRow(since, "retention", RET_DIM, dv, "cohortActiveUsers", String(a)));
      raw.push(rawRow(since, "retention", RET_DIM, dv, "cohortTotalUsers", "100"));
    }
  return raw;
}

function addCohort(map, key, date, nth, dimVal, active, total) {
  const rec = map.get(key) ?? { date, nth, dimVal, active: 0, total: 0 };
  if (active !== undefined) {
    rec.active += active;
    rec.seenA = true;
  }
  if (total !== undefined) {
    rec.total += total;
    rec.seenT = true;
  }
  map.set(key, rec);
}

function retentionRows(cohorts) {
  const out = [];
  const sizes = new Map(); // date|dimVal -> cohort size (identical at every offset)
  for (const rec of cohorts.values()) {
    if (!rec.seenT || !rec.seenA || !(rec.total > 0)) continue;
    const dimKey = rec.dimVal === null ? "" : CHANNEL_KEY;
    const dimVal = rec.dimVal ?? "";
    const sizeKey = `${rec.date}|${dimKey}|${dimVal}`;
    const n = Math.max(sizes.get(sizeKey)?.n ?? 0, rec.total);
    sizes.set(sizeKey, { date: rec.date, dimKey, dimVal, n });
    const metric = RETENTION_DAYS[rec.nth];
    if (metric)
      out.push(metricRow(rec.date, id, metric, r4(rec.active / rec.total), dimKey, dimVal));
  }
  for (const s of sizes.values())
    out.push(metricRow(s.date, id, "cohort_users", s.n, s.dimKey, s.dimVal));
  return out;
}

// Raw rows -> canonical rows. Retention pairs active/total per (date, offset, channel); the blended
// (no-dimension) figure sums the channel partition, so both come from the one request.
export function normalize(raw) {
  const out = [];
  const cohorts = new Map();
  for (const r of raw) {
    if (r.report === "events") {
      if (FUNNEL_EVENTS.includes(r.dimension_value))
        out.push(metricRow(r.date, id, r.dimension_value, Number(r.value)));
    } else if (r.report === "users") {
      const metric = USER_METRICS[r.metric];
      if (metric) out.push(metricRow(r.date, id, metric, Number(r.value)));
    } else if (r.report === "retention") {
      const [nthRaw, channel] = String(r.dimension_value).split("|");
      const nth = Number(nthRaw);
      if (!Number.isFinite(nth)) continue;
      const v = Number(r.value);
      const a = r.metric === "cohortActiveUsers" ? v : undefined;
      const t = r.metric === "cohortTotalUsers" ? v : undefined;
      if (a === undefined && t === undefined) continue;
      addCohort(cohorts, `${r.date}|${nth}|`, r.date, nth, null, a, t);
      if (channel) addCohort(cohorts, `${r.date}|${nth}|c:${channel}`, r.date, nth, channel, a, t);
    } else if (r.report === "ad") {
      const cur = r.dimension_value || "";
      if (r.metric === "totalAdRevenue")
        out.push(metricRow(r.date, id, "ad_revenue", r4(Number(r.value)), "currency", cur));
      else if (r.metric === "publisherAdImpressions")
        out.push(metricRow(r.date, id, "ad_impressions", Number(r.value)));
    }
  }
  return out.concat(retentionRows(cohorts));
}
