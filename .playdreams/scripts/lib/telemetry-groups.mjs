// Generated project labels in the central telemetry report: token-bench runs and versioned scratch
// installs are not projects. Every per-project list folds each kind into ONE row by default
// (`telemetry-report.mjs --all-projects`, and the dashboard's toggle, list them one by one).
// No imports: the dashboard reads PROJECT_GROUPS without pulling in the report.

// token-bench arms (harness-dev token-bench-arm.mjs runIdOf): <yyyymmdd>-<hhmmss>-<shape>-<sha7>.
const BENCH = /^\d{8}-\d{6}-[a-z0-9-]+-[0-9a-f]{7}$/;
// Versioned scratch installs (`proj-<version>-<shape>`), like the upgrade-matrix fixtures.
const SCRATCH = /^proj-\d+\.\d+\.\d+-[a-z0-9-]+$/;

export const projectTypeOf = (label) =>
  BENCH.test(label) ? "bench" : SCRATCH.test(label) ? "scratch" : "field";

export const PROJECT_GROUPS = Object.freeze([
  { type: "bench", label: "bench runs", pattern: BENCH.source },
  { type: "scratch", label: "scratch installs", pattern: SCRATCH.source },
]);

/** The group a label belongs to, or undefined for a field project. */
export const groupOf = (label) => {
  const type = projectTypeOf(String(label ?? ""));
  return PROJECT_GROUPS.find((g) => g.type === type);
};

/**
 * `rows` with each generated kind merged into one row, labelled "<kind> (<distinct labels>)".
 * `merge(members)` builds the folded row's other fields. Field rows keep their order; folded rows
 * follow them.
 */
export function foldGenerated(rows, key, merge) {
  const out = [];
  const groups = new Map();
  for (const r of rows ?? []) {
    const g = groupOf(r?.[key]);
    if (!g) out.push(r);
    else groups.set(g, [...(groups.get(g) ?? []), r]);
  }
  for (const [g, ms] of groups)
    out.push({ ...merge(ms), [key]: `${g.label} (${new Set(ms.map((m) => m[key])).size})` });
  return out;
}

const newest = (vals) => vals.filter(Boolean).sort().at(-1) ?? "";
const oldest = (vals) => vals.filter(Boolean).sort()[0] ?? "";

/** The full report's per-project lists, folded (or untouched with `all`). */
export function foldCentralLists(r, { all = false } = {}) {
  if (all) return r;
  const latestBy = (ms, seen) =>
    [...ms].sort((a, b) => String(b[seen]).localeCompare(String(a[seen])))[0] ?? {};
  return {
    ...r,
    outdated: foldGenerated(r.outdated, "project", (ms) => {
      const top = latestBy(ms, "lastSeen");
      const behind = ms
        .filter((m) => m.reason !== "unknown")
        .map((m) => Number(m.behind))
        .filter(Number.isFinite);
      return {
        version: top.version ?? "",
        reason: behind.length ? "behind" : "unknown",
        behind: behind.length ? Math.max(...behind) : "",
        lastSeen: newest(ms.map((m) => m.lastSeen)),
      };
    }),
    byProject: foldGenerated(r.byProject, "project", (ms) => ({
      n: ms.reduce((s, m) => s + (Number(m.n) || 0), 0),
      active_days: "-", // days overlap across members: a sum would overstate it
      last_seen: newest(ms.map((m) => m.last_seen)),
    })),
    reportingOff: foldGenerated(r.reportingOff, "project", (ms) => ({
      version: latestBy(ms, "last_seen").version ?? "",
      off_since: oldest(ms.map((m) => m.off_since)),
    })),
    insightRows: (r.insightRows ?? []).map((i) => {
      const g = groupOf(i?.project);
      return g ? { ...i, project: g.label } : i;
    }),
  };
}
