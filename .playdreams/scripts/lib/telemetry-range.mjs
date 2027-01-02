// Date range for the central telemetry report (`telemetry-report.mjs --central --from --to`) and
// the dashboard: inclusive UTC days, either bound optional. A collector that understands
// `/report?from=&to=` echoes `range` and has already scoped every slice; an older one returns
// all-time aggregates, and scopeReport re-aggregates them here from the payload's raw rows.

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day (YYYY-MM-DD, UTC) or a thrown error naming the flag. */
export function parseDay(v, flag) {
  const s = String(v ?? "");
  const d = new Date(`${s}T00:00:00Z`);
  if (!DAY.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s)
    throw new Error(`${flag} must be a real date YYYY-MM-DD (got "${s.slice(0, 40)}")`);
  return s;
}

/** `{ from, to }` from argv (`--from`, `--to`); throws on a missing/bad value or from > to. */
export function parseRange(argv) {
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i < 0 ? "" : parseDay(argv[i + 1], flag);
  };
  const from = get("--from");
  const to = get("--to");
  if (from && to && from > to) throw new Error(`--from ${from} is after --to ${to}`);
  return { from, to };
}

/** Whether a ts (ISO or bare day) is in the range; an unbounded range matches everything. */
export function inRange(ts, { from = "", to = "" } = {}) {
  if (!from && !to) return true;
  const d = String(ts ?? "").slice(0, 10);
  return !!d && (!from || d >= from) && (!to || d <= to);
}

export const isBounded = (r) => !!(r?.from || r?.to);

export function rangeLabel({ from = "", to = "" } = {}) {
  if (!from && !to) return "range: all time (UTC)";
  return `range: ${from || "earliest"} .. ${to || "latest"} (UTC, inclusive)`;
}

export function rangeQuery({ from = "", to = "" } = {}) {
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  const s = q.toString();
  return s ? `?${s}` : "";
}

// Group rows by the named keys, summing `weight(row)`; sorted by n desc, then keys asc.
function group(rows, keys, weight, out = "n") {
  const m = new Map();
  for (const r of rows) {
    const k = JSON.stringify(keys.map((key) => r[key] ?? ""));
    const g = m.get(k) ?? {
      ...Object.fromEntries(keys.map((key) => [key, r[key] ?? ""])),
      [out]: 0,
    };
    g[out] += weight(r);
    m.set(k, g);
  }
  return [...m.entries()]
    .sort((a, b) => b[1][out] - a[1][out] || (a[0] < b[0] ? -1 : 1))
    .map(([, g]) => g);
}

const nOf = (r) => Number(r.n) || 1;
const one = () => 1;
const okZero = (r) => r.ok === 0 || r.ok === false || r.ok === "0";

/** Re-aggregate an all-time /report payload for the range from its raw rows (older Worker). */
function fromRaw(p, range) {
  const ev = (p.rawEvents ?? []).filter((r) => inRange(r.ts, range));
  const ax = (p.rawAux ?? []).filter((r) => inRange(r.ts, range));
  const ins = (p.insightRows ?? []).filter((r) => inRange(r.ts, range));
  const kind = (k) => ev.filter((r) => r.kind === k);
  const mcp = kind("mcp").filter((r) => r.server != null);
  const mcpKeys = ["engine", "server", "class"];
  const errs = new Map(
    group(mcp, mcpKeys, (r) => (okZero(r) ? nOf(r) : 0), "err").map((g) => [
      JSON.stringify(mcpKeys.map((k) => g[k])),
      g.err,
    ]),
  );
  const mcpRows = group(mcp, mcpKeys, nOf, "calls").map((g) => ({
    ...g,
    err: errs.get(JSON.stringify(mcpKeys.map((k) => g[k]))) ?? 0,
  }));
  const days = new Map();
  for (const r of ev) {
    const d = days.get(r.project) ?? { project: r.project, n: 0, days: new Set(), last_seen: "" };
    d.n += nOf(r);
    d.days.add(String(r.ts).slice(0, 10));
    if (String(r.ts) > d.last_seen) d.last_seen = r.ts;
    days.set(r.project, d);
  }
  return {
    byKind: group(ev, ["kind", "engine", "genre"], nOf),
    mcp: mcpRows,
    art: group(
      ax.filter((r) => r.source === "cost" && r.failReason != null),
      ["genre", "provider", "failReason"],
      one,
    ).map(({ failReason, ...g }) => ({
      genre: g.genre,
      provider: g.provider,
      reason: failReason,
      n: g.n,
    })),
    agents: group(
      kind("agent").filter((r) => r.reasonCode),
      ["agent", "reasonCode"],
      nOf,
    ).map((g) => ({ agent: g.agent, reason: g.reasonCode, n: g.n })),
    usage: group(
      ax.filter((r) => r.source === "run"),
      ["engine", "stage"],
      one,
    ),
    companion: group(
      ax
        .filter((r) => r.source === "reply")
        .map((r) => ({ channel: r.verdict ? "used-option" : "comment-only" })),
      ["channel"],
      one,
    ),
    insights: group(ins, ["category"], one),
    insightRows: ins,
    byDay: group(
      ev.map((r) => ({ day: String(r.ts).slice(0, 10), n: r.n })),
      ["day"],
      nOf,
    ).sort((a, b) => (a.day < b.day ? -1 : 1)),
    byProject: [...days.values()]
      .sort((a, b) => b.n - a.n)
      .map((d) => ({
        project: d.project,
        n: d.n,
        active_days: d.days.size,
        last_seen: d.last_seen,
      })),
    byVersion: group(ev, ["version"], nOf),
    hookgate: group(
      kind("hookgate").filter((r) => r.action === "block"),
      ["gate"],
      nOf,
    ),
    gaps: group(
      mcp.filter((r) => r.match === "none" || r.match === "partial"),
      ["server", "tool", "match"],
      nOf,
    ),
    rawEvents: ev,
    rawAux: ax,
    attemptRows: (p.attemptRows ?? []).filter((r) => inRange(r.ts, range)),
    agentCost: [],
    skills: [],
    routes: [],
    replay: null,
  };
}

/**
 * The payload scoped to `range`, tagged `rangeSource` (server | client | none) with `rangeNotes`
 * saying what a client-side range could not cover. State lists (outdated, reportingOff) keep only
 * rows seen in the range, in every mode.
 */
export function scopeReport(payload, range) {
  const p = payload ?? {};
  if (!isBounded(range)) return { ...p, rangeSource: p.range ? "server" : "none", rangeNotes: [] };
  const state = {
    outdated: (p.outdated ?? []).filter((x) => inRange(x.lastSeen, range)),
    reportingOff: (p.reportingOff ?? []).filter((x) => inRange(x.off_since ?? x.last_seen, range)),
  };
  if (p.range) return { ...p, ...state, rangeSource: "server", rangeNotes: [] };
  const notes = [
    "The collector does not filter by date yet (Worker deploy pending): this range was applied on this machine to the raw rows the report returned.",
    "Not range-filterable until then, so left out: per-agent token cost, skill runs, routing misses and memory replay.",
  ];
  if (p.rawCapped)
    notes.push(
      `WARNING: raw rows are capped at the newest ${p.rawRowsCap} per table, so a range reaching before the oldest returned row is incomplete.`,
    );
  return { ...p, ...fromRaw(p, range), ...state, rangeSource: "client", rangeNotes: notes };
}
