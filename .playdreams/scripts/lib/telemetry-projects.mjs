// Projects view of the central telemetry report (`telemetry-report.mjs --central [--projects]`):
// one row per project that has sent telemetry. Identity is the project LABEL every row carries
// (the folder name a project reports under); `installs` counts the distinct random project ids
// (project_status) behind a label. No user identity is ever sent, so none can be shown.
//
// A collector with the per-project slices (src/projects.js) supplies them already range-scoped;
// against an older one they are folded here from the payload's raw rows (sessions then unknown).
import { isFixtureProject, table } from "../telemetry-report.mjs";
import { PROJECT_GROUPS, projectTypeOf } from "./telemetry-groups.mjs";
import { inRange, isBounded } from "./telemetry-range.mjs";
import { termSafeDeep } from "./term-safe.mjs";

// Generated labels (bench runs, scratch installs): lib/telemetry-groups.mjs.
export { PROJECT_GROUPS, projectTypeOf };

/** One row per generated kind: counts summed, newest version, widest first/last seen. */
export function collapseGroups(rows) {
  const out = [];
  const groups = new Map();
  for (const r of rows) {
    const g = PROJECT_GROUPS.find((x) => x.type === r.type);
    if (!g) {
      out.push(r);
      continue;
    }
    if (!groups.has(g.type)) groups.set(g.type, { g, rows: [] });
    groups.get(g.type).rows.push(r);
  }
  for (const { g, rows: rs } of groups.values()) {
    const sum = (k) => rs.reduce((n, r) => n + (Number(r[k]) || 0), 0);
    const newest = [...rs].sort((a, b) => String(b.last).localeCompare(String(a.last)))[0];
    out.push({
      project: `${g.label} (${rs.length})`,
      type: g.type,
      installs: sum("installs"),
      reporting: rs.some((r) => r.reporting === "on")
        ? "on"
        : rs.some((r) => r.reporting === "off")
          ? "off"
          : "-",
      engine: [...new Set(rs.flatMap((r) => (r.engine ? r.engine.split("/") : [])))].join("/"),
      version: newest.version || rs.find((r) => r.version)?.version || "",
      first: minTs(...rs.map((r) => r.first)),
      last: maxTs(...rs.map((r) => r.last)),
      events: sum("events"),
      activeDays: null, // days overlap across members: a sum would overstate it
      sessions: rs.some((r) => r.sessions == null) ? null : sum("sessions"),
      costRows: sum("costRows"),
      runRows: sum("runRows"),
      insights: sum("insights"),
    });
  }
  out.sort(
    (a, b) => String(b.last).localeCompare(String(a.last)) || (a.project < b.project ? -1 : 1),
  );
  return out;
}

/** The four per-project slices folded from raw rows (older Worker; already range-scoped). */
export function slicesFromRaw(p) {
  const ev = new Map();
  const dims = new Map();
  for (const r of p.rawEvents ?? []) {
    const n = Number(r.n) || 1;
    const e = ev.get(r.project) ?? {
      project: r.project,
      n: 0,
      days: new Set(),
      first: "",
      last: "",
      sessions: null,
    };
    e.n += n;
    e.days.add(String(r.ts).slice(0, 10));
    if (!e.first || r.ts < e.first) e.first = r.ts;
    if (r.ts > e.last) e.last = r.ts;
    ev.set(r.project, e);
    const k = JSON.stringify([r.project, r.engine ?? "", r.version ?? ""]);
    const d = dims.get(k) ?? {
      project: r.project,
      engine: r.engine ?? "",
      version: r.version ?? "",
      n: 0,
      last: "",
    };
    d.n += n;
    if (r.ts > d.last) d.last = r.ts;
    dims.set(k, d);
  }
  const span = (rows, keyOf) => {
    const m = new Map();
    for (const r of rows) {
      const k = keyOf(r);
      const g = m.get(k.id) ?? { ...k.fields, n: 0, first: "", last: "" };
      g.n++;
      if (r.ts && (!g.first || r.ts < g.first)) g.first = r.ts;
      if (r.ts && r.ts > g.last) g.last = r.ts;
      m.set(k.id, g);
    }
    return [...m.values()];
  };
  return {
    projectEvents: [...ev.values()].map((e) => ({ ...e, days: e.days.size })),
    projectDims: [...dims.values()],
    projectAux: span(p.rawAux ?? [], (r) => ({
      id: `${r.project}\u0000${r.source}`,
      fields: { project: r.project, source: r.source },
    })),
    projectInsights: span(p.insightRows ?? [], (r) => ({
      id: r.project,
      fields: { project: r.project },
    })),
  };
}

const minTs = (...v) => v.filter(Boolean).sort()[0] ?? "";
const maxTs = (...v) => v.filter(Boolean).sort().at(-1) ?? "";

/** `{ rows, hiddenFixtures, sessionsKnown }` for the payload (already scoped to `range`). */
export function projectRows(payload, range) {
  const p = payload ?? {};
  const server = Array.isArray(p.projectEvents);
  const s = server ? p : slicesFromRaw(p);
  const rows = new Map();
  const row = (label) => {
    if (!rows.has(label))
      rows.set(label, {
        project: label,
        type: projectTypeOf(label),
        installs: 0,
        reporting: "-",
        engine: "",
        version: "",
        first: "",
        last: "",
        events: 0,
        activeDays: 0,
        sessions: server ? 0 : null,
        costRows: 0,
        runRows: 0,
        insights: 0,
        _dims: [],
        _ids: new Set(),
        _status: [],
      });
    return rows.get(label);
  };
  for (const e of s.projectEvents ?? [])
    Object.assign(row(e.project), {
      events: Number(e.n) || 0,
      activeDays: Number(e.days) || 0,
      sessions: e.sessions == null ? (server ? 0 : null) : Number(e.sessions),
      first: e.first ?? "",
      last: e.last ?? "",
    });
  for (const d of s.projectDims ?? []) row(d.project)._dims.push(d);
  for (const a of s.projectAux ?? []) {
    const r = row(a.project);
    if (a.source === "cost") r.costRows += Number(a.n) || 0;
    if (a.source === "run") r.runRows += Number(a.n) || 0;
    r.first = minTs(r.first, a.first);
    r.last = maxTs(r.last, a.last);
  }
  for (const i of s.projectInsights ?? []) {
    const r = row(i.project);
    r.insights += Number(i.n) || 0;
    r.first = minTs(r.first, i.first);
    r.last = maxTs(r.last, i.last);
  }
  for (const st of p.projects ?? []) {
    if (!rows.has(st.project) && isBounded(range) && !inRange(st.last_seen, range)) continue;
    const r = row(st.project);
    r._ids.add(st.project_id);
    r._status.push(st);
  }
  let hiddenFixtures = 0;
  const out = [];
  for (const r of rows.values()) {
    if (isFixtureProject(r.project)) {
      hiddenFixtures++;
      continue;
    }
    const engines = new Map();
    for (const d of r._dims)
      if (d.engine) engines.set(d.engine, (engines.get(d.engine) ?? 0) + (Number(d.n) || 0));
    const newest = r._dims
      .filter((d) => d.version)
      .sort((a, b) => String(b.last).localeCompare(String(a.last)))[0];
    const st = r._status.sort((a, b) => String(b.last_seen).localeCompare(String(a.last_seen)))[0];
    const { _dims, _ids, _status, ...rest } = r;
    out.push({
      ...rest,
      installs: _ids.size,
      reporting: !_status.length ? "-" : _status.some((x) => x.reporting !== "off") ? "on" : "off",
      engine: [...engines]
        .sort((a, b) => b[1] - a[1])
        .map(([k]) => k)
        .join("/"),
      version: newest?.version ?? st?.version ?? "",
      first: r.first || (r.events ? "" : (st?.last_seen ?? "")),
      last: r.last || (st?.last_seen ?? ""),
    });
  }
  out.sort(
    (a, b) => String(b.last).localeCompare(String(a.last)) || (a.project < b.project ? -1 : 1),
  );
  return { rows: out, hiddenFixtures, sessionsKnown: server };
}

const day = (ts) => String(ts ?? "").slice(0, 10);

/**
 * The Projects section as text. `payload` is remote data: made terminal-safe before rendering.
 * `all` lists bench runs and scratch installs one by one; by default each kind is one row and the
 * count line leads with the field projects alone.
 */
export function renderProjects(payload, range, { all = false } = {}) {
  const {
    rows: seen,
    hiddenFixtures,
    sessionsKnown,
  } = projectRows(termSafeDeep(payload ?? {}), range);
  const by = (t) => seen.filter((r) => r.type === t).length;
  const hidden = hiddenFixtures ? `; ${hiddenFixtures} upgrade-matrix fixture hidden` : "";
  const rows = all ? seen : collapseGroups(seen);
  const folded = PROJECT_GROUPS.filter((g) => by(g.type))
    .map((g) => `${by(g.type)} ${g.label}`)
    .join(" + ");
  const head = all
    ? `projects (${seen.length} seen; ${by("field")} field, ${by("bench")} bench, ${by("scratch")} scratch${hidden}):`
    : `projects (${by("field")} field${folded ? `; ${folded} folded into one row each, --all-projects lists them` : ""}${hidden}):`;
  const body = table(
    [
      "project",
      "type",
      "installs",
      "reporting",
      "engine",
      "version",
      "first seen",
      "last seen",
      "events",
      "days",
      "sessions",
      "cost",
      "runs",
      "insights",
    ],
    rows.map((r) => [
      r.project,
      r.type,
      r.installs || "-",
      r.reporting,
      r.engine || "-",
      r.version || "-",
      day(r.first) || "-",
      day(r.last) || "-",
      r.events,
      r.activeDays == null ? "-" : r.activeDays,
      r.sessions == null ? "-" : r.sessions,
      r.costRows,
      r.runRows,
      r.insights,
    ]),
  );
  const notes = [
    "type: bench = token-bench run, scratch = versioned scratch install, field = everything else. installs = distinct project ids behind the label.",
    "distribution (dev/public) is not sent by clients, so it cannot be shown (telemetry-backlog.md).",
  ];
  if (!sessionsKnown)
    notes.push(
      "sessions: '-' = this collector predates the per-project slices (Worker deploy pending).",
    );
  return [head, body, ...notes].join("\n");
}
