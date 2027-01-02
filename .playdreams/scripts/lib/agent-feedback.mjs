// THE FEEDBACK LEDGER (agent base/role-layer plan Task 6.3, D14, sections 10.1-10.2). One local JSONL
// row per decision about a persona's work, from AGENT-SIDE sources only: a gate stamp or rejection,
// an owner rule, a lesson `wrong:` mark. Nobody is asked anything. Fully separate from the
// Companion tool: no Companion module feeds or reads this ledger (agent-companion-separation test).
//
//   { ts, role, revs, revSource, localRev?, kind, trust, deliverable, reasonCode, ref, text? }
//
// `trust` is decided HERE, by code, from the kind (and whether the human wrote words) — never by the
// caller. `revs` is the revision the work was produced under (lib/persona-rev.mjs), null when not
// known. `text` is kept only on human-direct rows: verbatim, capped. CRAWL KEEPS TEXT LOCAL: this file
// has no telemetry stream (lib/telemetry-streams.mjs) and never leaves the project; only the
// structured `agent` events go central. Best-effort: a write never throws and never blocks.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";
import { cleanAttribution } from "./persona-rev.mjs";

export const AGENT_FEEDBACK = ".playdreams/var/tracking/agent-feedback.jsonl";
export const TEXT_CAP = 600;
/** D14 weights (the improver reads them; config may override there). */
export const TRUST_WEIGHTS = Object.freeze({
  owner: 3,
  "human-direct": 2,
  "human-decision": 1,
  "code-check": 1,
  "agent-self": 0,
});

// kind -> [trust with the human's words, trust without]
const KIND_TRUST = {
  "gate-approved": ["human-direct", "human-decision"],
  "gate-rejected": ["human-direct", "human-direct"],
  "owner-rule": ["human-direct", "human-direct"],
  "lesson-wrong": ["agent-self", "agent-self"],
};

/** The trust class of a signal kind (with or without human text), or null for an unknown kind. */
export function trustFor(kind, hasText) {
  const t = KIND_TRUST[kind];
  return t ? t[hasText ? 0 : 1] : null;
}

const hasWords = (t) => typeof t === "string" && t.trim() !== "";

/**
 * One ledger row from `{ role, kind, deliverable?, reasonCode?, ref?, text?, attribution? }`, or null
 * (no role or an unknown kind). `attribution` is a persona-rev attribution object.
 */
export function feedbackRow(f = {}, now = () => new Date().toISOString()) {
  if (typeof f.role !== "string" || !f.role) return null;
  const trust = trustFor(f.kind, hasWords(f.text));
  if (!trust) return null;
  const a = cleanAttribution(f.attribution); // the one validator (lib/persona-rev.mjs)
  return {
    ts: now(),
    role: f.role,
    revs: a.revs ?? null,
    revSource: a.revSource ?? "unknown",
    ...(a.localRev ? { localRev: a.localRev } : {}),
    kind: f.kind,
    trust,
    deliverable: f.deliverable ?? "",
    reasonCode: f.reasonCode ?? "",
    ref: f.ref ?? a.ref ?? "",
    ...(trust === "human-direct" && hasWords(f.text) ? { text: f.text.slice(0, TEXT_CAP) } : {}),
  };
}

// A test (or a hook it spawns) never writes the harness repo's own ledger (telemetry.mjs rule).
const underTestInOwnRepo = (root, fsLike) =>
  !!(process.env.NODE_TEST_CONTEXT || process.env.PLAYDREAMS_TEST_CHILD) &&
  fsLike === nodeFs &&
  nodePath.resolve(root) === nodePath.resolve(HARNESS_ROOT);

/** Append one row. Returns it, or null (refused, under test in the harness repo, or a write error). */
export function appendFeedback(f, { root = HARNESS_ROOT, fsLike = nodeFs, now } = {}) {
  try {
    if (underTestInOwnRepo(root, fsLike)) return null;
    const row = feedbackRow(f, now);
    if (!row) return null;
    const abs = nodePath.join(root, AGENT_FEEDBACK);
    fsLike.mkdirSync(nodePath.dirname(abs), { recursive: true });
    fsLike.appendFileSync(abs, `${JSON.stringify(row)}\n`);
    return row;
  } catch {
    return null;
  }
}

/** Every well-formed row (a corrupt line is skipped). Missing file -> []. */
export function readFeedback({ root = HARNESS_ROOT, fsLike = nodeFs } = {}) {
  let text;
  try {
    text = fsLike.readFileSync(nodePath.join(root, AGENT_FEEDBACK), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* skip a torn line */
    }
  }
  return out;
}
