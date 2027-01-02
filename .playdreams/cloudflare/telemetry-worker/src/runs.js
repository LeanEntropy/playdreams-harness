// Model-runs, skill and routing slices of /report (Phase 2.5 / 2.6). model-runs.jsonl rows land in
// `aux` with source='run' (telemetry-sync's `runs` stream); skill runs and routing misses are
// `events` rows. Every query here reads through the repaired views (the caller passes `q`).
//
//  - attemptRows: the raw attempt rows (phase start/end/stop/verdict, joined by attemptId), so the
//    client folds them exactly as lib/attempts.mjs foldAttempts does. Newest first, capped.
//  - agentCost:   per-agent (run-log `role`) dispatch count, tokens and estimated USD. Verdict rows
//    carry no tokens and are not an agent's work, so they are left out.
//  - skills:      `tool-run` rows that are skill runs: via "skill" (the Skill tool) or loadedBy
//    "file" (a SKILL.md read by file, e.g. a GDS workflow).
//  - routes:      domain-route misses, every enum field (point, domain, owner, actor) extracted.
//
// Fixture projects: the release upgrade matrix (dev tooling) installs real old
// releases into `p-<version>-<shape>[-variant]` scratch dirs with HARNESS_TELEMETRY=0, and each
// fresh install sends one "reporting off" status ping. They are not field projects, so /report
// drops them from `projects` / `reportingOff` / `outdated` and returns only their count.

export const ATTEMPT_ROWS_CAP = 10000;

const j = (k) => `json_extract(data,'$.${k}')`;

export const ATTEMPT_ROWS_SQL = `SELECT project, version, ts, ${j("role")} role, ${j("model")} model, ${j("attemptId")} attemptId, ${j("phase")} phase, ${j("terminal")} terminal, ${j("claimed")} claimed, ${j("verdictBy")} verdictBy, ${j("artifact")} artifact, ${j("outcome")} outcome, ${j("estimatedCostUsd")} estimatedCostUsd, ${j("inputTokens")} inputTokens, ${j("outputTokens")} outputTokens, ${j("roleRev")} roleRev FROM aux WHERE source='run' AND ${j("attemptId")} IS NOT NULL ORDER BY ts DESC LIMIT ${ATTEMPT_ROWS_CAP + 1}`;

export const AGENT_COST_SQL = `SELECT ${j("role")} role, count(DISTINCT COALESCE(${j("attemptId")}, 'row:' || id)) runs, COALESCE(sum(${j("inputTokens")}),0) inputTokens, COALESCE(sum(${j("outputTokens")}),0) outputTokens, COALESCE(sum(${j("estimatedCostUsd")}),0) costUsd FROM aux WHERE source='run' AND COALESCE(${j("phase")},'')!='verdict' AND ${j("role")} IS NOT NULL GROUP BY role ORDER BY costUsd DESC, runs DESC`;

export const SKILLS_SQL = `SELECT ${j("name")} name, sum(n) n, sum(CASE WHEN ${j("loadedBy")}='file' THEN n ELSE 0 END) file, sum(CASE WHEN ${j("outcome")}='fail' THEN n ELSE 0 END) fail FROM events WHERE kind='tool-run' AND (${j("via")}='skill' OR ${j("loadedBy")}='file') AND ${j("name")} IS NOT NULL GROUP BY name ORDER BY n DESC`;

export const ROUTES_SQL = `SELECT ${j("point")} point, ${j("domain")} domain, ${j("owner")} owner, ${j("actor")} actor, sum(n) n FROM events WHERE kind='domain-route' GROUP BY point, domain, owner, actor ORDER BY n DESC`;

/** The four slices, read through `q` (the repaired-view query helper). */
export async function runSlices(q) {
  const [attempts, agentCost, skills, routes] = await Promise.all([
    q(ATTEMPT_ROWS_SQL),
    q(AGENT_COST_SQL),
    q(SKILLS_SQL),
    q(ROUTES_SQL),
  ]);
  return {
    attemptRows: attempts.slice(0, ATTEMPT_ROWS_CAP),
    attemptRowsCap: ATTEMPT_ROWS_CAP,
    attemptRowsCapped: attempts.length > ATTEMPT_ROWS_CAP,
    agentCost,
    skills,
    routes,
  };
}

const FIXTURE_PROJECT = /^(?:p-\d+\.\d+\.\d+-[a-z0-9-]+|um-[A-Za-z0-9]+|pd-upgrade-matrix-[A-Za-z0-9]+)$/;

/** Whether a project label is an upgrade-matrix scratch install rather than a field project. */
export const isFixtureProject = (label) => FIXTURE_PROJECT.test(String(label ?? ""));

/** The per-row harness version: the row's own stamp (lib/row-stamp.mjs), else the batch's. */
export function rowVersion(rec, batchVersion) {
  const v = rec?.harnessVersion;
  return typeof v === "string" && /^\d+\.\d+\.\d+/.test(v) ? v.slice(0, 40) : batchVersion;
}
