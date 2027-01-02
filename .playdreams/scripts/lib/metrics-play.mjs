// Google Play adapter — acquisition (store listing visitors / acquisitions by traffic source) and
// installs, read from the Play-managed Cloud Storage STATISTICS bucket, not the Reporting API.
// Play writes monthly CSVs, refreshed daily with a lag of a few days, per package and month:
//   stats/store_performance/store_performance_<pkg>_<YYYYMM>_traffic_source.csv
//   stats/installs/installs_<pkg>_<YYYYMM>_overview.csv
// The bucket is shared by every app of the developer account, so the package prefix is mandatory
// (and re-checked on every listed name). The files are UTF-16LE with a BOM (decodeReportBuffer).
//
// Config — no built-in default, a missing value fails naming the variable:
//   GOOGLE_PLAY_SERVICE_ACCOUNT_JSON  PATH to the service account key (read access on the bucket)
//   GOOGLE_PLAY_PACKAGE_NAME          the app package
//   PLAY_STATS_BUCKET                 the bucket, or PLAY_DEVELOPER_ID -> pubsite_prod_<id>
import { missingKeyMessage } from "./env-keys.mjs";
import { getServiceAccountToken } from "./google-auth.mjs";
import { parseCsv } from "./metrics-csv.mjs";
import { metricRow } from "./metrics-normalize.mjs";

export const id = "play";
export const REQUIRED_ENV = ["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON", "GOOGLE_PLAY_PACKAGE_NAME"];
export const MANDATORY_REPORTS = ["store_performance", "installs"];

const SCOPE = "https://www.googleapis.com/auth/devstorage.read_only";
const GCS = "https://storage.googleapis.com/storage/v1/b";
const SP = "store_performance";
const M_VISITORS = "store_listing_visitors";
const M_ACQ = "store_listing_acquisitions";
const M_INSTALLS = "daily_user_installs";
const REPORTS = [
  { name: SP, dir: "stats/store_performance/store_performance_", keep: /_traffic_source\.csv$/i },
  { name: "installs", dir: "stats/installs/installs_", keep: /_overview\.csv$/i },
];

const blank = (v) => v === undefined || v === null || String(v).trim() === "";

export function resolveConfig(env, { root } = {}) {
  if (blank(env.GOOGLE_PLAY_PACKAGE_NAME))
    throw new Error(missingKeyMessage("GOOGLE_PLAY_PACKAGE_NAME", { root }));
  const developerId = blank(env.PLAY_DEVELOPER_ID) ? "" : String(env.PLAY_DEVELOPER_ID).trim();
  if (blank(env.PLAY_STATS_BUCKET) && !developerId)
    throw new Error(
      `${missingKeyMessage("PLAY_DEVELOPER_ID", { root })} (or set PLAY_STATS_BUCKET to the full bucket name)`,
    );
  const bucket = blank(env.PLAY_STATS_BUCKET)
    ? `pubsite_prod_${developerId}`
    : String(env.PLAY_STATS_BUCKET).trim();
  return { developerId, bucket, packageName: String(env.GOOGLE_PLAY_PACKAGE_NAME).trim() };
}

// Every YYYYMM touched by the inclusive [since, until] range.
export function monthsInRange(since, until) {
  const out = [];
  let [y, m] = [Number(since.slice(0, 4)), Number(since.slice(5, 7))];
  const [ey, em] = [Number(until.slice(0, 4)), Number(until.slice(5, 7))];
  for (let i = 0; i < 240 && (y < ey || (y === ey && m <= em)); i++) {
    out.push(`${y}${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

// BOM-sniffing decode: UTF-16LE (the normal Play case), UTF-16BE, UTF-8 with or without BOM.
export function decodeReportBuffer(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString("utf16le");
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    const swapped = Buffer.from(b.subarray(2));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)
    return b.subarray(3).toString("utf8");
  return b.toString("utf8");
}

// A raw Play "Traffic source" string -> a coarse channel. Paid and third-party win before the broad
// organic keywords ("Google Ads" must not be swallowed by a "google" match).
export function mapTrafficSource(raw) {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!s) return "unknown";
  if (s.includes("ads") || s.includes("adwords") || s.includes(" ac")) return "google_ads";
  if (s.includes("third") || s.includes("referr")) return "third_party";
  if (s.includes("instant")) return "instant";
  if (["organic", "google play", "play store", "search", "explore"].some((k) => s.includes(k)))
    return "organic";
  return "other";
}

function parseNum(v) {
  const n = Number(String(v ?? "").replace(/[",%\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

async function listObjects(fetchFn, bucket, prefix, token) {
  const names = [];
  let pageToken;
  do {
    const url = new URL(`${GCS}/${encodeURIComponent(bucket)}/o`);
    url.searchParams.set("prefix", prefix);
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const res = await fetchFn(url.toString(), { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`list ${prefix}*: HTTP ${res.status}`);
    const json = JSON.parse(await res.text());
    for (const it of json.items ?? []) names.push(it.name);
    pageToken = json.nextPageToken;
  } while (pageToken);
  return names;
}

async function downloadObject(fetchFn, bucket, name, token) {
  const url = `${GCS}/${encodeURIComponent(bucket)}/o/${encodeURIComponent(name)}?alt=media`;
  const res = await fetchFn(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`download ${name}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// Case- and whitespace-insensitive column lookup: Play's real header capitalises only the first word.
function colGetter(row) {
  const map = new Map();
  for (const [k, v] of Object.entries(row)) map.set(k.toLowerCase().replace(/\s+/g, " ").trim(), v);
  return (name) => map.get(name.toLowerCase());
}

// A decoded report -> raw rows for this package and range.
export function parseReport(report, text, { packageName, since, until }) {
  const out = [];
  for (const r of parseCsv(text).rows) {
    const get = colGetter(r);
    const date = String(get("date") ?? "").trim();
    const pkg = String(get("package name") ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < since || date > until) continue;
    if (pkg && pkg !== packageName) continue;
    if (report === SP) {
      const base = {
        date,
        report: SP,
        dimension: "traffic_source",
        dimension_value: String(get("traffic source") ?? "").trim(),
      };
      const visitors = get("store listing visitors");
      const acq = get("store listing acquisitions");
      if (visitors !== undefined)
        out.push({ ...base, metric: M_VISITORS, value: String(parseNum(visitors)) });
      if (acq !== undefined) out.push({ ...base, metric: M_ACQ, value: String(parseNum(acq)) });
    } else {
      const installs = get("daily user installs");
      if (installs !== undefined)
        out.push({
          date,
          report: "installs",
          dimension: "",
          dimension_value: "",
          metric: M_INSTALLS,
          value: String(parseNum(installs)),
        });
    }
  }
  return out;
}

async function pullReport(ctx, rep, yyyymm, raw, notes) {
  const prefix = `${rep.dir}${ctx.packageName}_${yyyymm}`;
  const names = (await listObjects(ctx.fetchFn, ctx.bucket, prefix, ctx.token)).filter(
    (n) => n.startsWith(`${prefix}_`) && rep.keep.test(n),
  );
  if (names.length === 0) {
    notes.push(`no ${rep.name} report for ${yyyymm} yet (the stats bucket lags by days)`);
    return;
  }
  for (const name of names) {
    const text = decodeReportBuffer(await downloadObject(ctx.fetchFn, ctx.bucket, name, ctx.token));
    const rows = parseReport(rep.name, text, ctx);
    raw.push(...rows);
    notes.push(`${name}: ${rows.length} row(s) in range`);
  }
}

export async function fetchRaw({
  since,
  until,
  env,
  fetchFn = fetch,
  now = Date.now,
  readFileFn,
  root,
}) {
  for (const key of REQUIRED_ENV)
    if (blank(env[key])) throw new Error(missingKeyMessage(key, { root }));
  const { bucket, packageName } = resolveConfig(env, { root });
  const { accessToken } = await getServiceAccountToken({
    saPath: String(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON).trim(),
    scope: SCOPE,
    fetchFn,
    now,
    readFileFn,
    envVar: "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
  });
  const ctx = { fetchFn, bucket, packageName, since, until, token: accessToken };
  const raw = [];
  const notes = [`bucket gs://${bucket}, package ${packageName}, ${since}..${until}`];
  const failedReports = [];
  for (const rep of REPORTS) {
    const rows = [];
    try {
      for (const yyyymm of monthsInRange(since, until))
        await pullReport(ctx, rep, yyyymm, rows, notes);
      raw.push(...rows);
    } catch (e) {
      failedReports.push(rep.name); // a partial month set is never written as if complete
      notes.push(`${rep.name} report failed: ${e.message}`);
    }
  }
  return { raw, notes, failedReports };
}

// Deterministic sample rows for --dry-run: no network.
export function sampleRaw({ since, until }) {
  const channels = [
    { source: "Google Play (organic)", visitors: 500, acq: 120 },
    { source: "Google Ads / AC", visitors: 80, acq: 30 },
    { source: "Third-party referrers", visitors: 40, acq: 8 },
  ];
  const raw = [];
  for (const date of new Set([since, until])) {
    for (const c of channels) {
      const base = { date, report: SP, dimension: "traffic_source", dimension_value: c.source };
      raw.push({ ...base, metric: M_VISITORS, value: String(c.visitors) });
      raw.push({ ...base, metric: M_ACQ, value: String(c.acq) });
    }
    raw.push({
      date,
      report: "installs",
      dimension: "",
      dimension_value: "",
      metric: M_INSTALLS,
      value: "150",
    });
  }
  return raw;
}

// Raw rows -> canonical rows. Per date: store_listing_acquisitions per channel
// (install_source=<channel>) and in total, store_listing_views total, store_listing_conversion =
// acquisitions / views. `installs` comes ONLY from the installs overview — store-listing
// acquisitions are never relabelled as installs.
export function normalize(raw) {
  const out = [];
  const byDate = new Map();
  for (const r of raw) {
    if (r.report === "installs" && r.metric === M_INSTALLS) {
      out.push(metricRow(r.date, id, "installs", parseNum(r.value)));
    } else if (r.report === SP) {
      const dm = byDate.get(r.date) ?? new Map();
      const channel = mapTrafficSource(r.dimension_value);
      const rec = dm.get(channel) ?? { visitors: 0, acq: 0 };
      if (r.metric === M_VISITORS) rec.visitors += parseNum(r.value);
      else if (r.metric === M_ACQ) rec.acq += parseNum(r.value);
      dm.set(channel, rec);
      byDate.set(r.date, dm);
    }
  }
  for (const [date, dm] of byDate) {
    let views = 0;
    let acq = 0;
    for (const channel of [...dm.keys()].sort()) {
      const rec = dm.get(channel);
      views += rec.visitors;
      acq += rec.acq;
      out.push(
        metricRow(date, id, "store_listing_acquisitions", rec.acq, "install_source", channel),
      );
    }
    out.push(metricRow(date, id, "store_listing_acquisitions", acq));
    out.push(metricRow(date, id, "store_listing_views", views));
    if (views > 0)
      out.push(
        metricRow(date, id, "store_listing_conversion", Math.round((acq / views) * 10000) / 10000),
      );
  }
  return out;
}
