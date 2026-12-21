// Knowledge rows (agents-KB plan §7): field-knowledge nominations and text-free upgrade rows sent by
// telemetry-sync's `knowledge` stream. The ingest key is public, so every row is an UNAUTHENTICATED
// claim: each is revalidated here (exact keys at every level, enums, a one-line claim within
// CLAIM_MAX and the pinned outbound shape list, a sha256 token, allowlisted evidence refs, the
// fingerprint and eventId recomputed) and the cost is bounded — at most KNOWLEDGE_MAX_ROWS rows and
// KNOWLEDGE_MAX_BYTES of row JSON per request (over either → 413, nothing stored), one row per
// distinct eventId. The constants come from the vectors file the client is pinned to, so the two
// cannot drift. Every input row lands in exactly one result list; the batch's readable `project`
// label is never stored. GET /knowledge returns rows only (no per-fingerprint counts).
import V from "./fingerprint-vectors.json" with { type: "json" };
import { shapeRefusals } from "../../../scripts/lib/claim-shapes.mjs";
import { findingErrors, sourceUrlRefusals } from "../../../scripts/lib/research-finding.mjs";

export const KNOWLEDGE_MAX_ROWS = V.knowledgeMaxRows;
export const KNOWLEDGE_MAX_BYTES = V.knowledgeMaxBytes;
export const KNOWLEDGE_PAGE = 200;
const NOMINATION = "field-knowledge-nomination";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const FP_RE = /^[0-9a-f]{16}$/;
const HASH_RE = /^[0-9a-f]{7,64}$/;
const VERSION_RE = /^(?:\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)?$/;
const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_RE = /^fk-[a-z0-9]+(?:-[a-z0-9]+){1,12}$/;
const REF_RES = V.evidenceRefPatterns.map((p) => new RegExp(p));
const PROVEN = V.proofClasses.filter((p) => p !== "unproven");
const enc = new TextEncoder();
const bytes = (v) => enc.encode(JSON.stringify(v)).length;
const genrePath = (g) => typeof g === "string" && g.split("/").every((p) => SEGMENT.test(p));

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(String(s)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
/** The port of field-knowledge-record.mjs fingerprintOf (pinned by the vectors' fingerprints). */
export const fingerprintOf = async (r) =>
  (await sha256Hex([r.agent, r.scope, r.genre ?? "", r.engine, r.kind, norm(r.claim)].join("\n"))).slice(0, 16);

const keysErr = (obj, keys, where) => {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return `${where} must be an object`;
  const got = Object.keys(obj).sort();
  const want = [...keys].sort();
  return got.length === want.length && got.every((k, i) => k === want[i]) ? null : `${where} keys must be exactly ${want.join(",")}`;
};

function metaReason(m, finding = false) {
  const agent = m?.source === "agent";
  if (finding && !agent) return "a finding is sent only as an agent row";
  const k = keysErr(m, finding ? V.findingMetaKeys : agent ? V.agentMetaKeys : V.metaKeys, "meta");
  if (k) return k;
  if (!V.nominationSources.includes(m.source)) return "meta.source is not a nomination source";
  if (!DATE_RE.test(String(m.nominatedOn))) return "meta.nominatedOn must be YYYY-MM-DD";
  if (typeof m.harnessVersion !== "string" || !VERSION_RE.test(m.harnessVersion)) return "meta.harnessVersion must be semver";
  if (!TOKEN_RE.test(String(m.projectToken))) return "meta.projectToken must be a sha256 hex token";
  if (!agent) return null;
  if (finding ? m.proof !== V.findingProof : !V.proofClasses.includes(m.proof)) return "meta.proof is not a proof class";
  if (!Array.isArray(m.flags) || m.flags.some((f) => !V.flags.includes(f) || (!finding && f === "unlisted-source"))) return "meta.flags has an unknown flag";
  const o = m.observedIn;
  const ok = keysErr(o, ["engine", "genre"], "meta.observedIn");
  if (ok) return ok;
  if (!V.engines.includes(o.engine)) return "meta.observedIn.engine is not an engine";
  if (o.genre !== null && !genrePath(o.genre)) return "meta.observedIn.genre must be null or a genre path";
  return null;
}

async function recordReason(r, finding = false) {
  const k = keysErr(r, finding ? [...V.recordKeys, "reviewBy"] : V.recordKeys, "record");
  if (k) return k;
  if (r.status !== "nominated" || r.approvedBy !== null || r.approvedVia !== null) return "record must be nominated, unapproved";
  for (const [f, list] of [["agent", V.agents], ["scope", V.scopes], ["engine", V.engines], ["kind", V.kinds]])
    if (!list.includes(r[f])) return `record.${f} is not on its enum`;
  if (r.agent === "engineering" && r.engine === "any") return "an engineering record needs a concrete engine";
  if (r.scope === "universal" ? r.genre !== null : !genrePath(r.genre)) return "record.genre does not fit the scope";
  const c = r.claim;
  if (typeof c !== "string" || /[\r\n]/.test(c)) return "the claim must be one line";
  if (c.trim().length < 40 || c.length > V.claimMax) return `the claim must be 40..${V.claimMax} characters`;
  const shape = shapeRefusals(c);
  if (shape.length) return shape[0];
  const aw = keysErr(r.applyWhen, ["stages", "tags"], "record.applyWhen");
  if (aw) return aw;
  if (!Array.isArray(r.applyWhen.stages) || r.applyWhen.stages.some((s) => !V.stages.includes(s))) return "applyWhen.stages has an unknown stage";
  if (!Array.isArray(r.applyWhen.tags) || r.applyWhen.tags.some((t) => !SEGMENT.test(String(t)))) return "applyWhen.tags must be kebab-case";
  if (!Array.isArray(r.evidence) || !r.evidence.length) return "record.evidence must be a non-empty array";
  for (const e of r.evidence) {
    const ek = keysErr(e, V.evidenceKeys, "evidence");
    if (ek) return ek;
    if (!V.evidenceTypes.includes(e.type) || !V.outcomes.includes(e.outcome)) return "evidence type or outcome is not on its enum";
    if (finding ? sourceUrlRefusals(e.ref).length : !REF_RES.some((re) => re.test(String(e.ref)))) return "evidence ref is not on the central allowlist";
    if (!HASH_RE.test(String(e.hash))) return "evidence hash must be hex";
  }
  if (r.supersedes !== null && !ID_RE.test(String(r.supersedes))) return "record.supersedes must be null or a record id";
  const fp = await fingerprintOf(r);
  if (r.fingerprint !== fp) return "the fingerprint does not match the record";
  if (r.id !== `fk-${r.agent}-${r.kind}-${fp.slice(0, 10)}`) return "the record id does not match the fingerprint";
  return null;
}

/** `{ eventId, reason }` for one wire row (reason null when valid), plus what is stored. */
export async function checkRow(row, day = new Date().toISOString().slice(0, 10)) {
  const eventId = typeof row?.eventId === "string" ? row.eventId.slice(0, 128) : "";
  if (!row || typeof row !== "object" || Array.isArray(row)) return { eventId, reason: "the row must be an object" };
  const { eventId: _id, ...body } = row;
  if (!TOKEN_RE.test(eventId)) return { eventId, reason: "eventId must be a sha256 hex id" };
  let reason;
  let expect;
  if (body.kind === "upgrade") {
    reason = keysErr(body, V.upgradeKeys, "upgrade");
    if (!reason && !FP_RE.test(String(body.fingerprint))) reason = "upgrade fingerprint must be 16 hex";
    if (!reason && !PROVEN.includes(body.proof)) reason = "upgrade proof must be a proven class";
    if (!reason && !DATE_RE.test(String(body.nominatedOn))) reason = "upgrade nominatedOn must be YYYY-MM-DD";
    if (!reason && (typeof body.harnessVersion !== "string" || !VERSION_RE.test(body.harnessVersion))) reason = "upgrade harnessVersion must be semver";
    if (!reason && !TOKEN_RE.test(String(body.projectToken))) reason = "upgrade projectToken must be a sha256 hex token";
    expect = !reason && (await sha256Hex(`${body.fingerprint}${body.projectToken}upgrade:${body.proof}`));
  } else {
    reason = keysErr(body, ["kind", "meta", "record"], "envelope");
    if (!reason && body.kind !== NOMINATION) reason = "envelope.kind is not a nomination";
    const finding = body.record?.kind === "finding";
    if (!reason) reason = metaReason(body.meta, finding);
    if (!reason) reason = await recordReason(body.record, finding);
    // A finding's sources: the same URL and title rules as the client (research-finding.mjs), no
    // accessed date after today, one evidence ref per source, a review-by date fitting its class.
    if (!reason && finding) reason = findingErrors(body.record, body.meta, { today: day })[0] ?? null;
    expect = !reason && (await sha256Hex(`${body.record.fingerprint}${body.meta.projectToken}`));
  }
  if (!reason && expect !== eventId) reason = "eventId does not match the row";
  if (reason) return { eventId, reason };
  const upgrade = body.kind === "upgrade";
  return {
    eventId,
    reason: null,
    store: {
      fingerprint: upgrade ? body.fingerprint : body.record.fingerprint,
      token: upgrade ? body.projectToken : body.meta.projectToken,
      agent: upgrade ? "" : body.record.agent,
      envelope: JSON.stringify(body),
    },
  };
}

/** Over the request caps → the reason (the whole request is refused with 413), else null. */
export function overCap(rows) {
  if (!Array.isArray(rows)) return "knowledge must be an array";
  if (rows.length > KNOWLEDGE_MAX_ROWS) return `more than ${KNOWLEDGE_MAX_ROWS} knowledge rows`;
  if (rows.reduce((n, r) => n + bytes(r), 0) > KNOWLEDGE_MAX_BYTES) return `more than ${KNOWLEDGE_MAX_BYTES} bytes of knowledge rows`;
  return null;
}

/** Validate and store; every input row lands in exactly one list. */
export async function ingestKnowledge(env, rows, day = new Date().toISOString().slice(0, 10)) {
  const out = { accepted: [], duplicate: [], rejected: [] };
  const seen = new Set();
  const valid = [];
  for (const row of rows) {
    const c = await checkRow(row, day);
    if (!c.reason && seen.has(c.eventId)) c.reason = "eventId repeated in the request";
    if (c.reason) out.rejected.push({ eventId: c.eventId, reason: c.reason });
    else valid.push(c);
    seen.add(c.eventId);
  }
  if (!valid.length) return out;
  const ins = env.DB.prepare("INSERT OR IGNORE INTO knowledge (event_id, fingerprint, project_token, agent, received_day, envelope) VALUES (?,?,?,?,?,?)");
  const res = await env.DB.batch(valid.map((c) => ins.bind(c.eventId, c.store.fingerprint, c.store.token, c.store.agent, day, c.store.envelope)));
  valid.forEach((c, i) => (Number(res[i]?.meta?.changes ?? 0) ? out.accepted : out.duplicate).push(c.eventId));
  return out;
}

/** GET /knowledge: rows only, oldest first, KNOWLEDGE_PAGE per call with a `next` cursor. */
export async function listKnowledge(env, url, includeProcessed = false) {
  const after = Math.max(0, Number.parseInt(url.searchParams.get("after") || "0", 10) || 0);
  const hide = includeProcessed ? "" : " AND NOT EXISTS (SELECT 1 FROM processed_knowledge p WHERE p.fingerprint = knowledge.fingerprint)";
  const { results } = await env.DB.prepare(`SELECT id, event_id, received_day, envelope FROM knowledge WHERE id > ?${hide} ORDER BY id LIMIT ${KNOWLEDGE_PAGE + 1}`).bind(after).all();
  const page = results.slice(0, KNOWLEDGE_PAGE);
  return {
    rows: page.map((r) => ({ eventId: r.event_id, receivedDay: r.received_day, envelope: JSON.parse(r.envelope) })),
    next: results.length > KNOWLEDGE_PAGE ? page[page.length - 1].id : null,
  };
}

/** /report's single knowledge figure: unprocessed rows (null when the table is missing — a database
 * not yet migrated keeps /report working). Rows, never per-fingerprint counts. */
export async function knowledgePending(env) {
  try {
    const r = await env.DB.prepare("SELECT count(*) n FROM knowledge WHERE NOT EXISTS (SELECT 1 FROM processed_knowledge p WHERE p.fingerprint = knowledge.fingerprint)").first();
    return Number(r?.n ?? 0);
  } catch {
    return null;
  }
}
