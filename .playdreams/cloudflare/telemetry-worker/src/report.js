// GET /report: cross-project aggregates for `telemetry-report.mjs --central` and the dashboard (the
// report runs locally only; no hosted page reads it). `d1RowsRead` is the D1 rows the events/aux
// queries read (meta.rows_read), logged on every call and warned above REPORT_ROWS_READ_WARN, so a
// query that turns super-linear shows up in `wrangler tail` before it eats the daily read budget.
import { CAPABILITY, capabilityReportCount, capabilityReportRows } from "./capability.js";
import { json } from "./ingest.js";
import { knowledgePending } from "./knowledge.js";
import { projectSlices } from "./projects.js";
import { hasFilter, inRange, rangeCond, rangedRepaired } from "./range.js";
import { COUNTS_SQL, MANGLED_COL, MANGLED_COND, repaired } from "./repair.js";
import { isFixtureProject, runSlices } from "./runs.js";
import { currentRelease, outdatedProjects, projectVersions } from "./versions.js";

// Insights a harvest already resolved live in `processed_insights` (fingerprint-keyed,
// see migrations/003). /report hides them BY DEFAULT — both the raw rows and the
// per-category tally, so counts and rows always agree — and `?includeProcessed=1`
// brings them back, since archiving retains the data and it must stay reachable.
// NOT EXISTS rather than NOT IN: NULL-safe, and it still matches insights whose
// fingerprint is '' (pre-fingerprint rows) because '' is never archived.
export const wantsProcessed = (url) => ["1", "true", "yes"].includes((url.searchParams.get("includeProcessed") || "").toLowerCase());
const NOT_ARCHIVED = "NOT EXISTS (SELECT 1 FROM processed_insights p WHERE p.fingerprint = insights.fingerprint)";
const where = (conds) => (conds.filter(Boolean).length ? ` WHERE ${conds.filter(Boolean).join(" AND ")}` : "");
// Read cap on the raw insight rows (a READ cap, not a store cap). Set high enough to
// carry the whole current backlog; the payload echoes it as `insightRowsCap` so the
// consumer can WARN when the returned count hits it — a silent truncation at 500 is
// exactly what this replaces.
export const INSIGHT_ROWS_CAP = 5000;
// Read cap on each raw-row array (rawEvents, rawAux): the newest this many are returned.
export const RAW_ROWS_CAP = 50000;
// One full report on a healthy store reads a few times its row count; far above that is a regression.
export const REPORT_ROWS_READ_WARN = 2_000_000;

const RAW_EVENTS_SQL = `SELECT project, project_id, account_id, key_id, version, ts, kind, engine, genre, lane, stage, n, json_extract(data,'$.server') server, json_extract(data,'$.tool') tool, json_extract(data,'$.class') class, json_extract(data,'$.ok') ok, json_extract(data,'$.match') AS "match", json_extract(data,'$.query') query, json_extract(data,'$.resultCount') resultCount, json_extract(data,'$.hit') hit, json_extract(data,'$.matched') matched, json_extract(data,'$.action') action, json_extract(data,'$.gate') gate, json_extract(data,'$.agent') agent, json_extract(data,'$.reasonCode') reasonCode FROM events ORDER BY ts DESC LIMIT ${RAW_ROWS_CAP + 1}`;
const RAW_AUX_SQL = `SELECT project, project_id, account_id, key_id, source, ts, engine, genre, json_extract(data,'$.provider') provider, json_extract(data,'$.model') model, json_extract(data,'$.outcome') outcome, json_extract(data,'$.n') n, json_extract(data,'$.failReason') failReason, json_extract(data,'$.stage') stage, json_extract(data,'$.scope') scope, json_extract(data,'$.verdict') verdict, ${MANGLED_COL} modelMangled FROM aux ORDER BY ts DESC LIMIT ${RAW_ROWS_CAP + 1}`;

// `range` ({ from, to }, inclusive UTC days; src/range.js) scopes every events/aux/insights slice and
// is echoed back, so a client can tell a ranged payload from an older Worker's all-time one. Store
// state (project_status, versions behind, repair accounting, knowledge backlog) stays all-time.
// The owner filters in effect, echoed only when set (an unfiltered payload keeps its old shape).
const filterEcho = (range) => Object.fromEntries(["projectId", "account", "keyId"].filter((k) => range[k]).map((k) => [k, range[k]]));

export async function report(env, includeProcessed = false, range = {}) {
  // Every events/aux read goes through the repaired views (src/repair.js, plan 1.7); qRaw does not.
  let rowsRead = 0;
  const qRaw = (sql) =>
    env.DB.prepare(sql)
      .all()
      .then((r) => {
        rowsRead += Number(r?.meta?.rows_read ?? 0);
        return r.results;
      });
  const q = (sql) => qRaw(rangedRepaired(range)(sql));
  const qAll = (sql) => qRaw(repaired(sql));
  const inR = rangeCond(range);
  const unarchived = where([includeProcessed ? "" : NOT_ARCHIVED, inR]);
  const [byKind, mcp, art, agents, usage, companion, insights, insightRows, byDay, byProject, byVersion, hookgate, gaps, rawEvents, rawAux, replayRows, allProjects, allLegacy, rawCounts, keptCounts, mangledRows] = await Promise.all([
    q("SELECT kind, engine, genre, sum(n) n FROM events GROUP BY kind, engine, genre ORDER BY n DESC"),
    // `class` (game|tooling, plan 1.5) is NULL on rows written before the tag; the client classes those.
    q("SELECT engine, json_extract(data,'$.server') server, json_extract(data,'$.class') class, sum(n) calls, sum(CASE WHEN json_extract(data,'$.ok')=0 THEN n ELSE 0 END) err FROM events WHERE kind='mcp' AND json_extract(data,'$.server') IS NOT NULL GROUP BY engine, server, class ORDER BY calls DESC"),
    // art failures come from the synced cost-ledger rows (aux source='cost').
    q("SELECT genre, json_extract(data,'$.provider') provider, json_extract(data,'$.failReason') reason, count(*) n FROM aux WHERE source='cost' AND reason IS NOT NULL GROUP BY genre, provider, reason ORDER BY n DESC"),
    q("SELECT json_extract(data,'$.agent') agent, json_extract(data,'$.reasonCode') reason, sum(n) n FROM events WHERE kind='agent' AND reason!='' GROUP BY agent, reason ORDER BY n DESC"),
    // where work concentrates — from synced model-runs (aux source='run').
    q("SELECT engine, json_extract(data,'$.stage') stage, count(*) n FROM aux WHERE source='run' GROUP BY engine, stage ORDER BY n DESC"),
    // companion channel mix — site reply used a structured option vs free-text comment.
    q("SELECT CASE WHEN COALESCE(json_extract(data,'$.verdict'),'')!='' THEN 'used-option' ELSE 'comment-only' END channel, count(*) n FROM aux WHERE source='reply' GROUP BY channel"),
    q(`SELECT category, count(*) n FROM insights${unarchived} GROUP BY category ORDER BY n DESC`),
    // raw insight rows (the harvest channel): most-recent first, capped, with origin project and version.
    q(`SELECT project, project_id, account_id, key_id, version, ts, category, observation, suggestion, severity, fingerprint FROM insights${unarchived} ORDER BY ts DESC LIMIT ${INSIGHT_ROWS_CAP}`),
    // ── dashboard slices: adoption per day, per-project activity, per version ──
    q("SELECT date(ts) day, sum(n) n FROM events GROUP BY day ORDER BY day"),
    q("SELECT project, sum(n) n, count(DISTINCT date(ts)) active_days, max(ts) last_seen FROM events GROUP BY project ORDER BY n DESC"),
    q("SELECT version, sum(n) n FROM events GROUP BY version ORDER BY n DESC"),
    // hook-gate friction, and the recipe/knowledge miss backlog (MCP verdicts none/partial).
    q("SELECT json_extract(data,'$.gate') gate, sum(n) n FROM events WHERE kind='hookgate' AND json_extract(data,'$.action')='block' GROUP BY gate ORDER BY n DESC"),
    q("SELECT json_extract(data,'$.server') server, json_extract(data,'$.tool') tool, json_extract(data,'$.match') AS \"match\", sum(n) n FROM events WHERE kind='mcp' AND json_extract(data,'$.match') IN ('none','partial') GROUP BY server, tool, \"match\" ORDER BY n DESC"),
    // raw timestamped rows so the offline dashboard recomputes every aggregate in a chosen range;
    // the NEWEST RAW_ROWS_CAP, one extra read so `rawCapped` says whether the cap bit.
    q(RAW_EVENTS_SQL),
    q(RAW_AUX_SQL),
    // memory-replay slice: blocks that dropped a live record (the Tier-2 retrieval go/no-go).
    q("SELECT COALESCE(sum(n),0) n, COALESCE(sum(CASE WHEN json_extract(data,'$.dropped')>0 THEN n ELSE 0 END),0) droppedN, COALESCE(sum(CASE WHEN json_extract(data,'$.truncated') IN (1,'true') THEN n ELSE 0 END),0) truncatedN FROM events WHERE kind='memory-replay'"),
    // per-project reporting status (migration 004): switched-off projects are LISTED, not lost.
    q(`SELECT project_id, account_id, project, version, reporting, last_seen, off_since FROM project_status ORDER BY reporting DESC, last_seen DESC`),
    // each project's version on its NEWEST event — covers pre-0.6 installs never in project_status.
    qAll("SELECT project, version, max(ts) last_seen FROM events GROUP BY project"),
    // repair accounting (plan 1.7): stored vs counted rows, and cost rows with a mangled model id
    qRaw(COUNTS_SQL),
    qAll(COUNTS_SQL),
    qAll(`SELECT count(*) n FROM aux WHERE ${MANGLED_COND}`),
  ]);
  const raw0 = rawCounts?.[0] ?? {};
  const kept0 = keptCounts?.[0] ?? {};
  const diff = (k) => Math.max(0, Number(raw0[k] ?? 0) - Number(kept0[k] ?? 0));
  const repair = { collapsed: { events: diff("ev"), aux: diff("ax") }, modelMangled: Number(mangledRows?.[0]?.n ?? 0) };
  const r = replayRows?.[0];
  const replay = r ? { n: r.n, droppedN: r.droppedN, truncatedN: r.truncatedN, droppedShare: r.n ? r.droppedN / r.n : null } : null;
  // Upgrade-matrix scratch installs (src/runs.js) are not field projects: counted, never listed.
  const projects = allProjects.filter((p) => !isFixtureProject(p.project));
  const fixtureProjects = allProjects.length - projects.length;
  const legacyVersions = allLegacy.filter((p) => !isFixtureProject(p.project));
  const slices = await runSlices(q);
  const perProject = await projectSlices(q, qRaw, where([inR]));
  const reportingOff = projects.filter((p) => p.reporting === "off");
  // Outdated installs (plan 1.3): at least OUTDATED_MINORS behind the current release, or unknown.
  const latestVersion = currentRelease(env, [...projects, ...legacyVersions].map((p) => p.version));
  const outdated = outdatedProjects(projectVersions(projects, legacyVersions), latestVersion);
  const pending = await knowledgePending(env);
  // Capability rows (src/capability.js) join the insight views with project '' and no row id; they
  // name no project, account or key, so a ?projectId= / ?account= / ?keyId= filter leaves them out.
  const capRows = hasFilter(range) ? [] : (await capabilityReportRows(env, includeProcessed, INSIGHT_ROWS_CAP)).filter((c) => inRange(c.ts, range));
  const capCount = !capRows.length ? 0 : inR ? capRows.length : await capabilityReportCount(env, includeProcessed);
  const allRows = capRows.length ? [...insightRows, ...capRows].sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, INSIGHT_ROWS_CAP) : insightRows;
  const tally = capRows.length ? [...insights.filter((x) => x.category !== CAPABILITY), { category: CAPABILITY, n: capCount }].sort((a, b) => b.n - a.n) : insights;
  const base = { ...(pending === null ? {} : { knowledgePending: pending }), byKind, mcp, art, agents, usage, companion, insights: tally, insightRows: allRows, insightRowsCap: INSIGHT_ROWS_CAP, includeProcessed, byDay, byProject, byVersion, hookgate, gaps };
  const rest = { replay, projects, reportingOff, fixtureProjects, latestVersion, outdated, repair, ...slices, ...perProject, range: { from: range.from ?? "", to: range.to ?? "", ...filterEcho(range) } };
  // D1 always reports rows_read; a store without meta (the test shim) logs nothing.
  if (rowsRead > 0) (rowsRead > REPORT_ROWS_READ_WARN ? console.warn : console.log)(JSON.stringify({ report: "d1-rows-read", rowsRead }));
  // Newest-first from SQL; the consumer re-sorts ascending. rawCapped = older rows were cut.
  const rawEventsCapped = rawEvents.length > RAW_ROWS_CAP;
  const rawAuxCapped = rawAux.length > RAW_ROWS_CAP;
  const cut = (rows) => rows.slice(0, RAW_ROWS_CAP);
  return json({ ...base, rawEvents: cut(rawEvents), rawAux: cut(rawAux), rawRowsCap: RAW_ROWS_CAP, rawCapped: rawEventsCapped || rawAuxCapped, rawEventsCapped, rawAuxCapped, ...rest, d1RowsRead: rowsRead });
}
