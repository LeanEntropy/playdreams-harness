// THE LESSON CHANNEL'S DATA LAYER: the source-event ledger, the candidate store, the audit trail.
//
// SOURCE EVENTS ARE THE STATE WRITERS, NOT STOP. The decidable completion events are the
// scope-state transitions — a gate stamp, a feature/fix-attempt step — and each one appends ONE
// line to `var/state/lesson-events.jsonl`, keyed on the state EDGE (`gate:B_gdd:pending>approved`,
// `feature:f-12:reviewed>fixed#2`): the transition, never the state. So a repeated Stop or a re-run
// of the same command cannot produce a second event for the same edge, and a stamp that changes
// nothing (approved -> approved) is no transition and no event. A rejected gate is never stamped,
// so "rejected twice for the same reason" is only observable from the stamp's `--notes`; the notes
// ride on the event when present, and no rejection signal is invented.
//
// Everything a candidate holds is DATA. A lesson text is stored verbatim and rendered only as a
// quoted block or a diff — never executed, never injected into a session as an instruction.
import nodeFs from "node:fs";
import { basename, dirname, join } from "node:path";
import { findLatestTranscript } from "../hooks/transcript-locate.mjs";
import { silenceLines } from "./lib/lesson-silence.mjs";
import { withLock } from "./lib/memory-lock.mjs";
import { deliverOffers } from "./lib/skill-offer-state.mjs";
import { pendingOverlapLines } from "./lib/skill-overlap.mjs";
import { LESSON_AUDIT, LESSON_EVENTS, LESSONS_DIR } from "./paths.mjs";

export const CANDIDATE_STATUSES = ["proposed", "applied", "rejected", "rolled-back", "routed"];

export function readJsonl(path, fsLike = nodeFs) {
  let text = "";
  try {
    if (!fsLike.existsSync(path)) return [];
    text = fsLike.readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* a torn line is skipped, never fatal */
    }
  }
  return out;
}

export function appendJsonl(path, rec, fsLike = nodeFs) {
  fsLike.mkdirSync(dirname(path), { recursive: true });
  fsLike.appendFileSync(path, `${JSON.stringify(rec)}\n`);
}

// ── the edge ledger ────────────────────────────────────────────────────────────────────────

/** The edge key. `attempt` distinguishes the fix cycles a feature legitimately repeats. */
export function edgeId({ kind, name, from, to, attempt }) {
  // A `proposal` edge records that a message proposed agent lessons (the staging source). It is
  // keyed on the message, never proof of anything (lesson-proof.mjs).
  if (kind === "proposal") return `proposal:${name}`;
  const base = `${kind}:${name}:${from}>${to}`;
  return kind === "feature" ? `${base}#${attempt ?? 0}` : base;
}

/** A gate stamp as an edge. `from` is the ledger's previous status, `to` the stamped variant. */
export function gateEdge(gate, before, after) {
  const prev = before?.gates?.[gate]?.status ?? "pending";
  const g = after.gates[gate];
  return { kind: "gate", name: gate, from: prev, to: g.status, notes: g.notes ?? "" };
}

/** A feature lifecycle step as an edge (planned->built->reviewed->fixed|done). */
export function featureEdge(before, after) {
  return {
    kind: "feature",
    name: after.feature?.id ?? "?",
    from: before?.feature?.status ?? "planned",
    to: after.feature?.status ?? "planned",
    attempt: after.feature?.fixAttempts ?? 0,
  };
}

export const isTransition = (edge) => edge.from !== edge.to;

export function readLedger(root = ".", { fsLike = nodeFs } = {}) {
  return readJsonl(join(root, LESSON_EVENTS), fsLike);
}

/**
 * Append one event for an edge — unless that edge is already in the ledger (idempotent by key)
 * or is not a transition at all. Returns `{ recorded, event }`.
 */
export function recordEvent(
  root,
  edge,
  { session = "", now = () => new Date().toISOString(), fsLike = nodeFs, lock = {} } = {},
) {
  const id = edgeId(edge);
  if (!isTransition(edge)) return { recorded: false, event: null, reason: "not a transition" };
  const path = join(root, LESSON_EVENTS);
  // The dedupe is read-then-append, so two simultaneous stamps could each miss the other's line.
  // The shared write lock makes it one transaction; like every memory write it NEVER refuses —
  // a held lock is waited on, then the write proceeds with a warning (a stamp must land).
  const { value, warning } = withLock(
    path,
    () => {
      const dup = readLedger(root, { fsLike }).find((e) => e.id === id);
      if (dup) return { recorded: false, event: dup, reason: "already recorded" };
      const event = {
        id,
        kind: edge.kind,
        name: edge.name,
        from: edge.from,
        to: edge.to,
        ...(edge.kind === "feature" ? { attempt: edge.attempt ?? 0 } : {}),
        ...(edge.notes ? { notes: String(edge.notes) } : {}),
        ts: now(),
        session,
      };
      appendJsonl(path, event, fsLike);
      return { recorded: true, event };
    },
    { fsLike, ...lock },
  );
  return warning ? { ...value, warning } : value;
}

/**
 * The one call the scope-state CLI makes after a save. Never throws (a stamp must not fail) — but
 * it does not fail SILENTLY either: a swallowed error here left no event and no signal, which reads
 * exactly like a transition with nothing to learn from.
 */
export function recordTransition(
  { kind, before, after, name, root = ".", session, now, fsLike },
  io = console,
) {
  try {
    const edge = kind === "gate" ? gateEdge(name, before, after) : featureEdge(before, after);
    const r = recordEvent(root, edge, { session: session ?? currentSessionId(root), now, fsLike });
    if (r.warning) io.error(`[lessons] ${r.warning}`);
    return r;
  } catch (e) {
    io.error(`[lessons] event not recorded: ${e?.message ?? e}`);
    return null;
  }
}

/** Best-effort: the runtime's session id, else the newest transcript's, else "". */
export function currentSessionId(root = ".") {
  if (process.env.CLAUDE_SESSION_ID) return process.env.CLAUDE_SESSION_ID;
  try {
    const p = findLatestTranscript(root);
    return p ? basename(p).replace(/\.jsonl$/, "") : "";
  } catch {
    return "";
  }
}

// ── the candidate store ────────────────────────────────────────────────────────────────────

const safeId = (id) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(id ?? "")))
    throw new Error(`bad lesson id "${id}"`);
  return String(id);
};
export const candidatePath = (root, id) => join(root, LESSONS_DIR, `${safeId(id)}.json`);

export function readCandidates(root = ".", { fsLike = nodeFs } = {}) {
  const dir = join(root, LESSONS_DIR);
  let names = [];
  try {
    names = fsLike.existsSync(dir)
      ? fsLike.readdirSync(dir).filter((n) => n.endsWith(".json"))
      : [];
  } catch {
    return [];
  }
  const out = [];
  for (const n of names.sort()) {
    try {
      out.push(JSON.parse(fsLike.readFileSync(join(dir, n), "utf8")));
    } catch {
      /* a torn candidate is not a candidate */
    }
  }
  return out;
}

export function readCandidate(root, id, { fsLike = nodeFs } = {}) {
  const p = candidatePath(root, id);
  if (!fsLike.existsSync(p)) return null;
  return JSON.parse(fsLike.readFileSync(p, "utf8"));
}

export function writeCandidate(root, c, { fsLike = nodeFs } = {}) {
  const p = candidatePath(root, c.id);
  fsLike.mkdirSync(dirname(p), { recursive: true });
  fsLike.writeFileSync(p, `${JSON.stringify(c, null, 2)}\n`);
  return p;
}

// ── the audit trail ────────────────────────────────────────────────────────────────────────

export function readAudit(root = ".", { fsLike = nodeFs } = {}) {
  return readJsonl(join(root, LESSON_AUDIT), fsLike);
}

export function appendAudit(
  root,
  rec,
  { now = () => new Date().toISOString(), fsLike = nodeFs } = {},
) {
  const entry = { ts: now(), ...rec };
  appendJsonl(join(root, LESSON_AUDIT), entry, fsLike);
  return entry;
}

// ── what /learn and the banner ask ─────────────────────────────────────────────────────────

/** Events no candidate cites and no `dismiss-event` closed — the un-distilled ones. A `proposal`
 * edge is staging bookkeeping, not a learning event, so it is never counted. */
export function pendingEvents(root = ".", { fsLike = nodeFs } = {}) {
  const cited = new Set(readCandidates(root, { fsLike }).map((c) => c.event));
  const dismissed = new Set(
    readAudit(root, { fsLike })
      .filter((a) => a.action === "dismissed" && a.event)
      .map((a) => a.event),
  );
  return readLedger(root, { fsLike }).filter(
    (e) => e.kind !== "proposal" && !cited.has(e.id) && !dismissed.has(e.id),
  );
}

// An agent-proposed lesson ("agent-lesson") is applied automatically after its checks, never by an
// owner's CLI approval or a Companion page, so it is not in this list and the banner never counts it.
export const AGENT_LESSON_KIND = "agent-lesson";
export function pendingCandidates(root = ".", { fsLike = nodeFs } = {}) {
  return readCandidates(root, { fsLike }).filter(
    (c) => c.status === "proposed" && c.kind !== AGENT_LESSON_KIND,
  );
}

// Mirrors lib/agent-lesson-store.mjs WITHHELD (not imported: that module imports this one).
const WITHHELD_REL = ".playdreams/var/knowledge/withheld.jsonl";
const WEEK_MS = 7 * 24 * 3600_000;

/** The SessionStart nudge: a count and a command, never a lesson's text. */
export function lessonBanner(root = ".", { fsLike = nodeFs, nowMs = Date.now() } = {}) {
  const out = [];
  // A lesson line that did not parse was refused at staging (agent-lesson-stage.mjs recordRefusals).
  const r = readJsonl(join(root, WITHHELD_REL), fsLike).filter(
    (w) => w.stage === "parse" && nowMs - Date.parse(w.at ?? "") <= WEEK_MS,
  ).length;
  if (r)
    out.push(
      `[lessons] ${r} lesson line${r === 1 ? "" : "s"} refused at staging in the last 7 days (malformed; reasons in ${WITHHELD_REL}) — the writer should re-emit them well-formed`,
    );
  out.push(...silenceLines(root, { nowMs, fsLike }));
  const n = pendingCandidates(root, { fsLike }).length;
  if (n)
    out.push(
      `[lessons] ${n} lesson candidate${n === 1 ? "" : "s"} pending the owner's approval — node .playdreams/scripts/lesson-propose.mjs list`,
    );
  const m = pendingEvents(root, { fsLike }).length;
  if (m) out.push(`[lessons] ${m} learning event${m === 1 ? "" : "s"} since last /learn`);
  // A skill gap: an unanswered offer is named once; an accepted gap's status line repeats until it
  // is installed and closed, so "we agreed to write it" never reads like "it exists".
  out.push(...deliverOffers(root, readCandidates(root, { fsLike }), "sessionStart", { fsLike }));
  // A local skill an update flagged as overlapping a new harness skill, until the owner dismisses it.
  out.push(...pendingOverlapLines(root, { fsLike }));
  return out;
}
