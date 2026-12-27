// POST /ingest after authentication and limits (src/worker.js): store one parsed, size-checked
// batch. Every stored string is clipped to its FIELD_MAX and every `data` blob to DATA_MAX_BYTES
// (src/body-limit.js: truncate, never reject a row); `clipped` in the response counts the cuts.
import { attachmentColumn } from "./attachment.js";
import { capabilityStatements, isCapability } from "./capability.js";
import { MINT_RESERVE, mintArgs } from "./budget.js";
import { makeClipper, objectsOf } from "./body-limit.js";
import { ingestKnowledge, overCap } from "./knowledge.js";
import { rowVersion } from "./runs.js";
import { currentRelease } from "./versions.js";

export const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

// A row's client-stamped id (plan 0.6), or null. Pre-0.6 clients send none; NULL never collides
// in the UNIQUE index, so their rows land exactly as before (backward compatible).
const idOf = (r) => (typeof r?.eventId === "string" && r.eventId ? r.eventId.slice(0, 128) : null);

// An existing row is refreshed by anyone; legacy-key senders can do nothing else.
const STATUS_UPDATE = `UPDATE project_status SET project=?2, version=?3, reporting=?4, last_seen=?5,
  off_since = CASE WHEN ?4='off' THEN COALESCE(off_since, ?5) ELSE NULL END,
  account_id = CASE WHEN ?6 = '' THEN account_id ELSE ?6 END
  WHERE project_id=?1 AND (?6 = '' OR account_id = CASE WHEN EXISTS (SELECT 1 FROM project_status s WHERE s.project_id=?1 AND s.account_id=?6) THEN ?6 ELSE '' END)`;
// The status key is (project_id, account_id) (migration 016): an account refreshes its own row, else
// claims the project's account-less row (written before 016, or by a legacy-key upload). An upload
// with no account (legacy key, or a verify answer naming no user) refreshes the id's rows as before.
// A new row lands only when the MINT_RESERVE just before it in the same batch reserved a mint
// (changes() > 0; it reserves only while no row exists), so no failure can create one uncharged.
const STATUS_INSERT = `INSERT INTO project_status (project_id, project, version, reporting, last_seen, off_since, account_id)
  SELECT ?1, ?2, ?3, ?4, ?5, CASE WHEN ?4='off' THEN ?5 ELSE NULL END, ?6 WHERE changes() > 0
  ON CONFLICT(project_id, account_id) DO NOTHING`;

// Reporting status (owner decision 7): a PD-key sender refreshes its row or creates one within
// DAILY_MINTS new project ids a day; a legacy-key sender only refreshes. The statements ride the
// row batch (one transaction); `outcome(results)` reads the explicit status-write result the client
// acknowledges: {status:"saved"} or {status:"skipped", reason}.
function statusStatements(env, body, c, auth, { projectId, project, version }) {
  if (!projectId) return { stmts: [], outcome: () => ({ status: "skipped", reason: "no-project-id" }) };
  const reporting = body.reporting === "off" ? "off" : "on";
  const seen = c.s(body.sentAt, "sentAt") || new Date().toISOString();
  const args = [projectId, project, version, reporting, seen, auth.account ?? ""];
  const update = env.DB.prepare(STATUS_UPDATE).bind(...args);
  const changed = (r) => Number(r?.meta?.changes ?? 0) > 0;
  if (auth.legacy) return { stmts: [update], outcome: ([u]) => (changed(u) ? { status: "saved" } : { status: "skipped", reason: "unknown-project" }) };
  const mint = env.DB.prepare(MINT_RESERVE).bind(...mintArgs(env, auth.sender, projectId, Date.now(), auth.account ?? ""));
  const insert = env.DB.prepare(STATUS_INSERT).bind(...args);
  return { stmts: [update, mint, insert], outcome: ([u, , i]) => (changed(u) || changed(i) ? { status: "saved" } : { status: "skipped", reason: "mint-limit" }) };
}

// How many identical events the client folded into one row (telemetry-sync's `coalesced`), 1 when
// absent or malformed; capped so a forged count cannot dominate a report on its own.
export const COALESCED_MAX = 100_000;
const countOf = (v) => (Number.isInteger(v) && v > 1 ? Math.min(v, COALESCED_MAX) : 1);
// The row's harnessVersion stamp, once it became the row's `version` column (src/runs.js), is not
// stored a second time inside `data`.
const stamped = (r) => {
  if (rowVersion(r, null) === null) return r;
  const { harnessVersion: _v, ...rest } = r;
  return rest;
};

// INSERT OR IGNORE + the UNIQUE event_id index: a re-sent row (lost response, a crash between
// the POST and the cursor write, two flushes racing) adds nothing. `inserted` counts real adds.
// The row label: the name an older client still sends, else the projectId (current clients send no
// name, only the random id), so every GROUP BY project keys per project; "unknown" with neither.
// `account` (src/sender.js): pd-auth's userId of the uploading PD key, '' for none; `keyId`: pd-auth's
// 8-hex key id of that key, '' for a legacy key (migration 016).
export async function ingest(body, env, auth = { legacy: false, sender: "", account: "", keyId: "" }) {
  const c = makeClipper();
  const version = c.s(body.version, "version");
  const [telemetry, insights, costs, runs, decisions, replies] = ["telemetry", "insights", "costs", "runs", "decisions", "replies"].map((k) => objectsOf(body[k]));
  const projectId = c.s(body.projectId, "projectId");
  const project = c.s(body.project, "project") || projectId || "unknown";
  const account = typeof auth.account === "string" ? auth.account : "";
  const keyId = typeof auth.keyId === "string" && /^[0-9a-f]{8}$/.test(auth.keyId) ? auth.keyId : "";
  // Knowledge rows (src/knowledge.js): over the row or byte cap → 413 for the WHOLE request, nothing stored.
  const capErr = body.knowledge === undefined ? null : overCap(body.knowledge);
  if (capErr) return json({ error: capErr }, Array.isArray(body.knowledge) ? 413 : 400);
  const ver = (r) => c.s(rowVersion(r, version), "version");
  const stmts = [];
  const ev = env.DB.prepare("INSERT OR IGNORE INTO events (project, version, ts, kind, engine, genre, lane, stage, data, event_id, project_id, n, account_id, key_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  for (const e of telemetry) {
    const { ts, kind, ctx: rawCtx, eventId: _id, coalesced, ...rest } = stamped(e);
    const ctx = rawCtx && typeof rawCtx === "object" ? rawCtx : {};
    stmts.push(ev.bind(project, ver(e), c.s(ts, "ts"), c.s(kind, "kind"), c.s(ctx.engine, "ctx"), c.s(ctx.genre, "ctx"), c.s(ctx.lane, "ctx"), c.s(ctx.stage, "ctx"), c.data(rest), idOf(e), projectId, countOf(coalesced), account, keyId));
  }
  // A skill-nomination attachment is re-checked (src/attachment.js); a failing one is dropped, never the insight.
  const ins = env.DB.prepare("INSERT OR IGNORE INTO insights (project, version, ts, category, observation, suggestion, severity, fingerprint, event_id, project_id, attachment, account_id, key_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
  // Capability rows never enter `insights` (src/capability.js): their own keyless-order table,
  // day-only times, no project columns; rejected when the batch names a project.
  const cap = capabilityStatements(env, body, insights.filter(isCapability));
  stmts.push(...cap.stmts);
  let attachmentsRejected = 0;
  for (const i of insights) {
    if (isCapability(i)) continue;
    const attachment = await attachmentColumn(i.attachment);
    if (i.attachment !== undefined && !attachment) attachmentsRejected++;
    stmts.push(ins.bind(project, ver(i), c.s(i.ts, "ts"), c.s(i.category, "category"), c.s(i.observation, "observation"), c.s(i.suggestion, "suggestion"), c.s(i.severity, "severity") || "info", c.s(i.fingerprint, "fingerprint"), idOf(i), projectId, attachment, account, keyId));
  }
  // Each row's `version` is its own harnessVersion stamp when it carries one (src/runs.js rowVersion).
  // cost-ledger / model-runs / companion events — source-tagged, engine/genre stamped by the client.
  const aux = env.DB.prepare("INSERT OR IGNORE INTO aux (project, version, source, ts, engine, genre, data, event_id, project_id, account_id, key_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  const pushAux = (rows, source) => {
    for (const r of rows) {
      const { ts, engine, genre, eventId: _id, ...rest } = stamped(r);
      stmts.push(aux.bind(project, ver(r), source, c.s(ts, "ts"), c.s(engine, "ctx"), c.s(genre, "ctx"), c.data(rest), idOf(r), projectId, account, keyId));
    }
  };
  pushAux(costs, "cost"); pushAux(runs, "run"); pushAux(decisions, "decision"); pushAux(replies, "reply");
  const rows = stmts.length;
  const status = statusStatements(env, body, c, auth, { projectId, project, version });
  stmts.push(...status.stmts);
  let results;
  try {
    results = stmts.length ? await env.DB.batch(stmts) : [];
  } catch {
    return json({ error: "store-unavailable" }, 503); // fail closed, nothing stored; the client retries
  }
  const inserted = results.slice(0, rows).reduce((n, r) => n + Number(r?.meta?.changes ?? 0), 0);
  const reportingStatus = status.outcome(results.slice(rows));
  const latestVersion = await releaseFor(env, version);
  const knowledge = body.knowledge === undefined ? null : await ingestKnowledge(env, body.knowledge);
  return json({ ...(knowledge ? { knowledge } : {}), ok: true, events: telemetry.length, insights: insights.length, aux: costs.length + runs.length + decisions.length + replies.length, inserted, reportingStatus, ...(c.clipped ? { clipped: c.clipped } : {}), ...(attachmentsRejected ? { attachmentsRejected } : {}), ...(cap.rejected ? { capabilityRejected: cap.rejected } : {}), ...(latestVersion ? { latestVersion } : {}) });
}

// The current release, piggybacked on every sync response (plan 1.4) so an uploading install gets
// the [update] banner with no GitHub token. Old clients ignore the field. Never fails an ingest.
async function releaseFor(env, batchVersion) {
  try {
    if (currentRelease(env)) return currentRelease(env);
    const { results } = await env.DB.prepare("SELECT DISTINCT version FROM project_status").all();
    return currentRelease(env, [batchVersion, ...results.map((r) => r.version)]);
  } catch {
    return null;
  }
}
