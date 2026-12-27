// THE `knowledge` STREAM — which outbox rows may leave automatically, and how the collector's per-row
// answer moves the cursor. Only a row backed by a local agent lesson leaves: a `source: "agent"`
// envelope (or a text-free upgrade row for one) whose fingerprint, owner and claim match a local
// agent candidate in status `applied` with `kb.sendable: true`. A row whose candidate was rolled
// back, withheld, edited or deleted stays home, and so does a row whose hash the hook writer never
// recorded (knowledge-provenance.mjs: a hand-written or hand-edited row). Every other row (manual, harvest, the promote
// route, anything older) is skipped here and stays on the manual `export --out` path.
//
// Each sendable row is checked again before it leaves (structure, taxonomy, leak inventory,
// CLAIM_MAX, the central evidence allowlist, the byte cap) and must pass the outbound scrub
// byte-identical. Any failure — a scanner error included — WITHHOLDS the row: not altered, not sent,
// its fingerprint and reason in withheld.jsonl. Knowledge rows skip anonymize (it would break the
// fingerprint) and travel in their own chunks of at most KNOWLEDGE_MAX_ROWS rows and
// KNOWLEDGE_MAX_BYTES of row JSON; the worker enforces the same numbers (fingerprint-vectors.json).
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { KNOWLEDGE_EXPORTED, KNOWLEDGE_OUTBOX, NOMINATION_KIND } from "../field-knowledge.mjs";
import { agentCandidates, readLines, WITHHELD } from "./agent-lesson-store.mjs";
import { PROOF_CLASSES } from "./field-knowledge-nomination.mjs";
import { leakDeps, nominationErrors, UPGRADE_KEYS } from "./knowledge-outbox.mjs";
import { provenanceSet, rowHash } from "./knowledge-provenance.mjs";
import { gitUserNames, projectNames, scrubBatch } from "./outbound-scrub.mjs";
import { sourceUrlRefusals } from "./research-finding.mjs";
import { lessonEvidencePattern } from "./roles-derive.mjs";

// Re-exported so the worker-port vectors test reads the upgrade key order from here instead of
// importing the outbox writer module (which would make it a guarded writer file).
export { UPGRADE_KEYS };

export const KNOWLEDGE_MAX_ROWS = 50;
export const KNOWLEDGE_MAX_BYTES = 64 * 1024;
// The central evidence allowlist: a lesson candidate file, a design-log decision id, or a persona or
// engineering log `#lesson-…` heading. Anything else (a docs/ path, a scene) withholds the row.
export const EVIDENCE_REF_PATTERNS = [
  "^\\.playdreams/var/lessons/L-\\d{8}-[0-9a-f]{6}\\.json$",
  "^DL-\\d+$",
  lessonEvidencePattern(), // every knowledge role's log, from the registry
];
const REF_RES = EVIDENCE_REF_PATTERNS.map((p) => new RegExp(p));
const PROVEN = PROOF_CLASSES.filter((p) => p !== "unproven");
const FP_RE = /^[0-9a-f]{16}$/;
// A row the hook writer did not record (knowledge-provenance.mjs): hand-written, or edited since.
const NO_PROVENANCE = "no hook provenance (the harness hooks did not write this row)";
const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");
export const rowBytes = (rec) => Buffer.byteLength(JSON.stringify(rec));

/** The row's collector id: sha256(fingerprint ‖ projectToken), plus the proof for an upgrade. */
export const eventIdOf = (row) =>
  row.kind === "upgrade"
    ? sha256(`${row.fingerprint}${row.projectToken}upgrade:${row.proof}`)
    : sha256(`${row.record?.fingerprint}${row.meta?.projectToken}`);

/**
 * The candidate check over one read of the local candidates: why `record` may not leave, or null.
 * It must match an applied, sendable agent lesson by fingerprint, owner and exact claim.
 */
export function candidateIndex(root, { fsLike = nodeFs } = {}) {
  const byFp = new Map();
  for (const c of agentCandidates(root, { fsLike })) if (c.fingerprint) byFp.set(c.fingerprint, c);
  return (record) => {
    const c = byFp.get(record?.fingerprint);
    if (!c) return "no local agent lesson behind the row";
    if (c.status !== "applied") return `its lesson is ${c.status ?? "not applied"}`;
    if (c.kb?.sendable !== true) return "its lesson is local-only";
    if (c.role !== record.agent || c.lesson !== record.claim)
      return "the row does not match its lesson";
    return null;
  };
}

/** Why an envelope may not leave (central-only checks), or [] — never throws on its own input. */
export function centralRefusals(env) {
  const out = [];
  // A finding's evidence refs are its public source URLs, vetted by the source URL rules instead.
  if (env?.record?.kind === "finding") {
    for (const e of env.record.evidence ?? [])
      for (const why of sourceUrlRefusals(e?.ref)) out.push(`evidence source: ${why}`);
    return out;
  }
  for (const e of env?.record?.evidence ?? [])
    if (!REF_RES.some((re) => re.test(String(e?.ref ?? ""))))
      out.push(
        `evidence ref "${String(e?.ref ?? "").slice(0, 80)}" is not on the central allowlist`,
      );
  return out;
}

const scrubAlters = (rec, names) =>
  JSON.stringify(scrubBatch({ knowledge: [rec] }, names).payload.knowledge[0]) !==
  JSON.stringify(rec);

/**
 * Map the outbox rows past the cursor to stream entries. Returns `{ entries, withheld }`;
 * `withheld` = `[{ fingerprint, reason }]` for the caller to record. Never throws.
 */
export function knowledgeEntries(
  root,
  rows,
  { fsLike = nodeFs, leak = leakDeps, userNames: users = null, projectNames: own = null } = {},
) {
  const entries = [];
  const withheld = [];
  let blocked = null;
  let proven = null;
  let deps = null;
  let names = null;
  const withhold = (fingerprint, reason) =>
    withheld.push({ fingerprint: String(fingerprint ?? "?"), reason: reason.slice(0, 200) });
  const envelopeOf = (fp) =>
    rows.find((r) => r.rec?.kind === NOMINATION_KIND && r.rec.record?.fingerprint === fp)?.rec ??
    null;
  for (const { lineNo, rec } of rows) {
    const upgrade = rec?.kind === "upgrade";
    if (!upgrade && (rec?.kind !== NOMINATION_KIND || rec.meta?.source !== "agent")) continue;
    const fp = upgrade ? rec.fingerprint : rec.record?.fingerprint;
    try {
      blocked ??= candidateIndex(root, { fsLike });
      proven ??= provenanceSet(root, { fsLike });
      names ??= {
        userNames: users ?? gitUserNames(root),
        projectNames: own ?? projectNames(root),
      };
      let errors;
      if (upgrade) {
        const keys = Object.keys(rec).sort();
        errors = [];
        if (JSON.stringify(keys) !== JSON.stringify(UPGRADE_KEYS)) errors.push("upgrade keys");
        if (!PROVEN.includes(rec.proof)) errors.push("upgrade proof is not a proven class");
        if (!FP_RE.test(String(fp ?? ""))) errors.push("upgrade fingerprint is not 16 hex");
        const env = envelopeOf(fp) ?? outboxEnvelope(root, fp, fsLike);
        const why = env ? blocked(env.record) : "its lesson's envelope is not in the outbox";
        if (why) errors.push(why);
        else if (!proven.has(rowHash(env))) errors.push(`its envelope has ${NO_PROVENANCE}`);
      } else {
        const why = blocked(rec.record);
        if (why) {
          withhold(fp, why);
          continue;
        }
        deps ??= leak(root);
        errors = [...nominationErrors(rec, deps), ...centralRefusals(rec)];
      }
      if (!proven.has(rowHash(rec))) errors.push(NO_PROVENANCE);
      if (!errors.length && scrubAlters(rec, names))
        errors.push("the outbound scrub would alter the row");
      if (!errors.length && rowBytes(rec) > KNOWLEDGE_MAX_BYTES)
        errors.push("the row exceeds KNOWLEDGE_MAX_BYTES");
      if (errors.length) withhold(fp, errors.join("; "));
      else entries.push({ stream: "knowledge", lineNo, rec: { eventId: eventIdOf(rec), ...rec } });
    } catch (e) {
      withhold(fp, `scanner error: ${String(e?.message ?? e)}`);
    }
  }
  return { entries, withheld };
}

function outboxEnvelope(root, fp, fsLike) {
  for (const r of readLines(root, KNOWLEDGE_OUTBOX, fsLike))
    if (r?.kind === NOMINATION_KIND && r.record?.fingerprint === fp) return r;
  return null;
}

/** Append withheld rows once per (fingerprint, reason). Returns the count newly written. */
export function recordWithheld(
  root,
  list,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  if (!list?.length) return 0;
  try {
    const seen = new Set(
      readLines(root, WITHHELD, fsLike).map((w) => `${w.fingerprint}\n${w.reason}`),
    );
    const p = join(root, WITHHELD);
    fsLike.mkdirSync(dirname(p), { recursive: true });
    let n = 0;
    for (const w of list) {
      const k = `${w.fingerprint}\n${w.reason}`;
      if (seen.has(k)) continue;
      seen.add(k);
      fsLike.appendFileSync(p, `${JSON.stringify({ ...w, at: now() })}\n`);
      n++;
    }
    return n;
  } catch {
    return 0;
  }
}

/**
 * Validate the collector's answer to one knowledge chunk strictly. Returns `{ acked: Set, rejected:
 * Map<eventId, reason> }`, or null when the answer does not add up (acknowledges NOTHING): an older
 * worker with no `knowledge` field, a non-array list, an eventId not in the request, one listed
 * twice or in two lists, or a `rejected` entry with no reason.
 */
export function parseKnowledgeAck(body, requestIds) {
  const k = body?.knowledge;
  if (!k || typeof k !== "object" || Array.isArray(k)) return null;
  const { accepted, duplicate, rejected } = k;
  if (![accepted, duplicate, rejected].every(Array.isArray)) return null;
  const want = new Set(requestIds);
  const seen = new Set();
  const take = (id) => {
    if (typeof id !== "string" || !want.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  };
  for (const id of [...accepted, ...duplicate]) if (!take(id)) return null;
  const rej = new Map();
  for (const r of rejected) {
    if (!r || typeof r !== "object" || !take(r.eventId)) return null;
    if (typeof r.reason !== "string" || !r.reason.trim()) return null;
    rej.set(r.eventId, r.reason);
  }
  return { acked: new Set([...accepted, ...duplicate]), rejected: rej };
}

/**
 * The ack hook for a knowledge chunk: reads the response once, advances over the CONTIGUOUS PREFIX
 * of rows acknowledged or rejected (rejected → withheld), appends sent envelopes to exported.jsonl
 * BEFORE the cursor is written, and returns `{ advance }` — the knowledge cursor to commit, or null
 * to hold it. Never throws.
 */
export async function ackKnowledge(
  root,
  res,
  chunk,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  let body = null;
  try {
    body = JSON.parse(await res.text());
  } catch {
    return { advance: null, acked: 0 };
  }
  const recs = chunk.entries.map((e) => e.rec);
  const ack = parseKnowledgeAck(
    body,
    recs.map((r) => r.eventId),
  );
  if (!ack) return { advance: null, acked: 0 };
  let i = 0;
  while (i < recs.length && (ack.acked.has(recs[i].eventId) || ack.rejected.has(recs[i].eventId)))
    i++;
  if (i === 0) return { advance: null, acked: 0 };
  const done = recs.slice(0, i);
  const sent = done.filter((r) => ack.acked.has(r.eventId) && r.kind === NOMINATION_KIND);
  const day = now().slice(0, 10);
  if (sent.length) {
    const p = join(root, KNOWLEDGE_EXPORTED);
    fsLike.mkdirSync(dirname(p), { recursive: true });
    fsLike.appendFileSync(
      p,
      sent
        .map(
          (r) =>
            `${JSON.stringify({ fingerprint: r.record.fingerprint, exportedOn: day, via: "sync" })}\n`,
        )
        .join(""),
    );
  }
  recordWithheld(
    root,
    done
      .filter((r) => ack.rejected.has(r.eventId))
      .map((r) => ({
        fingerprint: r.kind === "upgrade" ? r.fingerprint : r.record?.fingerprint,
        reason: `rejected by the collector: ${ack.rejected.get(r.eventId)}`.slice(0, 200),
      })),
    { fsLike, now },
  );
  const advance = i === recs.length ? chunk.advance.knowledge : chunk.entries[i].lineNo;
  return { advance, acked: done.filter((r) => ack.acked.has(r.eventId)).length };
}
