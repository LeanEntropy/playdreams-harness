// The canonical metric vocabulary and the long-format row every source writes into
// daily-metrics.csv: date,source,metric,value,dimension_key,dimension_value — one fact per row. A
// metric with no breakdown leaves the dimension pair empty; a breakdown emits one row per bucket
// (dimension_key "install_source", "channel_group", ...). Every row is MEASURED data from a source.

export const NORMALIZED_COLUMNS = [
  "date",
  "source",
  "metric",
  "value",
  "dimension_key",
  "dimension_value",
];

// The adapters' raw dump shape (<source>-raw.csv), uniform across sources.
export const RAW_COLUMNS = ["date", "report", "dimension", "dimension_value", "metric", "value"];

// `owner` documents which source is expected to supply each metric; `kind` how to read the value.
export const METRICS = {
  sessions: { owner: "ga4", kind: "count" },
  active_users: { owner: "ga4", kind: "count" },
  new_users: { owner: "ga4", kind: "count" },
  first_open: { owner: "ga4", kind: "count" },
  cohort_users: { owner: "ga4", kind: "count" },
  retention_d1: { owner: "ga4", kind: "rate" },
  retention_d3: { owner: "ga4", kind: "rate" },
  retention_d7: { owner: "ga4", kind: "rate" },
  retention_d14: { owner: "ga4", kind: "rate" },
  retention_d30: { owner: "ga4", kind: "rate" },
  installs: { owner: "play", kind: "count" },
  store_listing_acquisitions: { owner: "play", kind: "count" },
  store_listing_views: { owner: "play", kind: "count" },
  store_listing_conversion: { owner: "play", kind: "rate" },
  ad_revenue: { owner: "admob", kind: "money" },
  ad_impressions: { owner: "admob", kind: "count" },
  ad_requests: { owner: "admob", kind: "count" },
  ad_matched_requests: { owner: "admob", kind: "count" },
  ad_fill_rate: { owner: "admob", kind: "rate" },
  ad_ecpm: { owner: "admob", kind: "money" },
};

export function metricRow(date, source, metric, value, dimKey = "", dimVal = "") {
  if (!Object.hasOwn(METRICS, metric)) throw new Error(`unknown metric "${metric}"`);
  return { date, source, metric, value, dimension_key: dimKey, dimension_value: dimVal };
}

// The natural key: a re-pull of the same (date, source, metric, dimension) replaces, never dupes.
export function rowKey(row) {
  return [row.date, row.source, row.metric, row.dimension_key, row.dimension_value].join("|");
}

const ORDER = ["date", "source", "metric", "dimension_key", "dimension_value"];

export function mergeRows(existing, fresh) {
  const map = new Map();
  for (const r of existing) map.set(rowKey(r), r);
  for (const r of fresh) map.set(rowKey(r), r);
  return [...map.values()].sort((a, b) => {
    for (const k of ORDER) {
      // Code-unit order, not localeCompare: the committed file must sort the same on every machine.
      const x = String(a[k] ?? "");
      const y = String(b[k] ?? "");
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  });
}
