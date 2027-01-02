// Per-project slices of /report (the Projects view of `telemetry-report.mjs --central`): one row
// per project LABEL, the identity every events/aux/insights row carries. Read through the caller's
// range-scoped query helpers, so a `?from=&to=` range narrows them like every other slice.
//
//  - projectEvents:   events, active days, first/last seen, distinct sessions (`data.session`).
//  - projectDims:     events per (project, engine, version) with the newest ts, so the client
//                     names the engine(s) and the latest version a project ran.
//  - projectAux:      synced cost / run / decision / reply rows per project and source.
//  - projectInsights: insights sent per project, archived ones included (it counts what was SENT).

export const PROJECT_EVENTS_SQL = `SELECT project, sum(n) n, count(DISTINCT date(ts)) days, min(ts) first, max(ts) last, count(DISTINCT NULLIF(COALESCE(json_extract(data,'$.session'),''),'')) sessions FROM events GROUP BY project ORDER BY n DESC`;
export const PROJECT_DIMS_SQL = "SELECT project, engine, version, sum(n) n, max(ts) last FROM events GROUP BY project, engine, version";
export const PROJECT_AUX_SQL = "SELECT project, source, count(*) n, min(ts) first, max(ts) last FROM aux GROUP BY project, source";
// Per project, PD account and PD key (migration 016): events per (project_id, account_id, key_id);
// '' = no account / a legacy key.
export const PROJECT_KEYS_SQL = "SELECT project_id, account_id, key_id, sum(n) n, min(ts) first, max(ts) last FROM events GROUP BY project_id, account_id, key_id ORDER BY n DESC";
export const projectInsightsSql = (where) => `SELECT project, count(*) n, min(ts) first, max(ts) last FROM insights${where} GROUP BY project`;

/** The five slices: `q` reads events/aux through the ranged views; `insWhere` is the insights WHERE. */
export async function projectSlices(q, qRaw, insWhere) {
  const [projectEvents, projectDims, projectAux, projectInsights, projectKeys] = await Promise.all([
    q(PROJECT_EVENTS_SQL),
    q(PROJECT_DIMS_SQL),
    q(PROJECT_AUX_SQL),
    qRaw(projectInsightsSql(insWhere)),
    q(PROJECT_KEYS_SQL),
  ]);
  return { projectEvents, projectDims, projectAux, projectInsights, projectKeys };
}
