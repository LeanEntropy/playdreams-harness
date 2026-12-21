import "./lib/script-run.mjs";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { newEventId } from "./lib/telemetry-ids.mjs";
import {
  COMPANION_AGENT_EVENTS,
  COMPANION_CURSOR,
  COMPANION_DECISIONS,
  COMPANION_DIR,
  COMPANION_REPLIES,
} from "./paths.mjs";

// Generic decision-companion core: CAPTURE + PERSIST for a "present options ->
// record a verdict + comment -> keep a decision history" loop. Domain-blind by
// design: it knows nothing about Jen, images, or any particular agent. The
// PRESENT step (rendering options for a human) lives in a domain-specific
// renderer (e.g. render-options-html.mjs) which this core must NOT import.
//
// Event schema (one NDJSON line per event):
//   { ts, agent, round, optionId, payloadKind, payloadRef, verdict, comment, supersedes }
// - payloadRef is a PATH/ref, never inline payload data (keeps the log small
//   and git-friendly).
// - verdict is an OPEN STRING. The core does NOT enum-validate it: Jen uses
//   keep|reject|modify; a future Civi would use pick|reject|defer.
// - payloadKind in {image,text,diagram} is the only renderer hint; the core
//   ignores it.
// - supersedes = the optionId this event replaces (models "Modify" -> a
//   regenerated option).
//
// This log is the CAPTURE/AUDIT trail, NOT the source of truth. After a round,
// the owning agent folds the chosen verdict into its canonical contract file
// (Jen -> .jen/art-direction.json).

// The Companion lives in a SHARED, git-tracked folder (so the decision history
// persists and is browsable). Both Jen (art) and Civi (design) write here,
// partitioned by the `agent` field. Every function still takes an explicit
// `path`, so the core stays domain-agnostic; these are convenience defaults.
export { COMPANION_DIR };
export const COMPANION_PATH = COMPANION_DECISIONS;
// The human -> AI write-back log, appended by the Companion server when a human
// approves / requests changes / comments on an item in the browser.
export const REPLIES_PATH = COMPANION_REPLIES;

// Append one event, stamping `ts`. Returns the stored event. `now` is
// injectable for deterministic tests.
export function appendEvent(event, path = COMPANION_PATH, now = () => new Date().toISOString()) {
  const stored = {
    ts: now(),
    agent: event.agent,
    round: event.round,
    optionId: event.optionId,
    payloadKind: event.payloadKind, // renderer hint only; core ignores it
    payloadRef: event.payloadRef, // path/ref, never inline data
    verdict: event.verdict ?? "", // open string; no enum validation
    comment: event.comment ?? "",
    supersedes: event.supersedes ?? null,
    // Additive, renderer-only hints — spread ONLY when present so pre-existing
    // log lines stay byte-identical and the core stays domain-agnostic:
    //   group   = stage/process/asset key; rounds sharing it fold in the sidebar
    //   context = a screenshot of the target screen with this asset placed
    //   prompt  = the generation prompt that produced this candidate
    ...(event.group ? { group: event.group } : {}),
    ...(event.context ? { context: event.context } : {}),
    ...(event.contextLabel ? { contextLabel: event.contextLabel } : {}),
    ...(event.prompt ? { prompt: event.prompt } : {}),
    ...(event.generatedAt ? { generatedAt: event.generatedAt } : {}), // when the asset was produced (else falls back to ts)
    eventId: event.eventId || newEventId(), // central-telemetry identity (lib/telemetry-ids.mjs)
  };
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(stored) + "\n");
  return stored;
}

// Read all events as an array, in append order. Missing file -> [].
export function readEvents(path = COMPANION_PATH) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

// Group events by round. Shape: { [round]: [event, ...] } preserving append
// order within each round. Missing file -> {}.
export function readRounds(path = COMPANION_PATH) {
  const out = {};
  for (const ev of readEvents(path)) {
    if (!out[ev.round]) out[ev.round] = [];
    out[ev.round].push(ev);
  }
  return out;
}

// Resolve the supersedes chain into the live set of options.
//
// Design decision (documented per the task): "latest verdict" is resolved per
// optionId by APPEND ORDER (last event for an optionId wins its verdict), then
// any optionId named in a later event's `supersedes` is dropped from the live
// set. So when A (modify) is later superseded by A2 (keep, supersedes:"A"), A
// is removed and A2 remains live.
//
// Return shape:
//   {
//     live: [event, ...]          // one (latest) event per still-live optionId
//     superseded: { [oldId]: newId }  // oldId -> the optionId that replaced it
//   }
export function latestVerdicts(path = COMPANION_PATH) {
  const events = readEvents(path);
  const latestByOption = new Map(); // optionId -> latest event (append order)
  const superseded = {}; // oldId -> superseding optionId

  for (const ev of events) {
    latestByOption.set(ev.optionId, ev);
    if (ev.supersedes != null && ev.supersedes !== "") {
      superseded[ev.supersedes] = ev.optionId;
    }
  }

  const live = [];
  for (const [optionId, ev] of latestByOption) {
    if (optionId in superseded) continue; // this option was replaced
    live.push(ev);
  }
  return { live, superseded };
}

// Count verdicts across all events. Shape:
//   { total, verdicts: { [verdict]: count } }
// Empty-string verdicts are counted under "" so unresolved options are visible.
export function summarize(path = COMPANION_PATH) {
  const events = readEvents(path);
  const verdicts = {};
  for (const ev of events) {
    const v = ev.verdict ?? "";
    verdicts[v] = (verdicts[v] ?? 0) + 1;
  }
  return { total: events.length, verdicts };
}

// --- human -> AI write-back ---------------------------------------------------
// A reply is what the HUMAN says back through the Companion UI about one item.
// Schema (one NDJSON line):
//   { ts, scope, ref, verdict, comment }
// - scope = the page slug or round the item belongs to (e.g. "page:art-mood",
//   "round:5"); ref = the stable item id (usually its image path).
// - verdict is an OPEN STRING (approve|changes|"" — the human may comment only).
// The owning agent READS these each turn and acts (regenerate, fold into a
// contract file, advance a gate); replies are an inbox, never the source of truth.
export function appendReply(
  reply,
  path = REPLIES_PATH,
  now = () => new Date().toISOString(),
  rand = () => Math.random().toString(36).slice(2, 6),
) {
  // anchor (optional, additive): normalized image coordinates {x,y} in 0..1 —
  // "the human pointed HERE". Stored only when shaped correctly.
  const a = reply.anchor;
  const anchor =
    a && Number.isFinite(a.x) && Number.isFinite(a.y)
      ? { x: Math.min(1, Math.max(0, a.x)), y: Math.min(1, Math.max(0, a.y)) }
      : null;
  const ts = now();
  const stored = {
    ts,
    // id (additive): every new reply gets a stable `<ts>-<4-char>` handle so an
    // edit/withdrawal can name it via `amends`. Old on-disk rows have none — they
    // still resolve (each is its own root). A caller-supplied id is preserved.
    id: reply.id ?? `${ts}-${rand()}`,
    scope: reply.scope ?? "",
    ref: reply.ref ?? "",
    verdict: reply.verdict ?? "",
    comment: reply.comment ?? "",
    ...(anchor ? { anchor } : {}),
    // Amendment fields (additive, spread ONLY when present so legacy rows stay
    // byte-identical): `amends` = the id this entry edits; `withdrawn` = drop the
    // whole chain; `origin` = "composer" for a general note not tied to an item.
    ...(reply.amends ? { amends: reply.amends } : {}),
    ...(reply.withdrawn ? { withdrawn: true } : {}),
    ...(reply.origin ? { origin: reply.origin } : {}),
    eventId: reply.eventId || newEventId(), // central-telemetry identity (lib/telemetry-ids.mjs)
  };
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(stored) + "\n");
  return stored;
}

// --- agent -> human events ----------------------------------------------------
// The other half of bi-directional: answers to "ask" replies, and acks that
// close the loop visibly ("✓ applied in Round 8"). NDJSON, append-only:
//   { ts, type: "answer"|"ack"|"note", agent, scope, ref, inReplyTo, message, appliedIn }
export const AGENT_EVENTS_PATH = COMPANION_AGENT_EVENTS;

export function appendAgentEvent(
  e,
  path = AGENT_EVENTS_PATH,
  now = () => new Date().toISOString(),
) {
  const TYPES = new Set(["answer", "ack", "note"]);
  if (!TYPES.has(e.type)) throw new Error(`Invalid agent event type: ${e.type}`);
  const stored = {
    ts: now(),
    type: e.type,
    agent: e.agent ?? "",
    scope: e.scope ?? "",
    ref: e.ref ?? "",
    inReplyTo: e.inReplyTo ?? "",
    message: e.message ?? "",
    appliedIn: e.appliedIn ?? "",
  };
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(stored) + "\n");
  return stored;
}

export function readAgentEvents(path = AGENT_EVENTS_PATH) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

// Read the RAW, unfolded reply log (append order). Missing file -> []. `sinceTs`
// (optional) keeps only replies strictly newer than an ISO timestamp. This is the
// AUDIT/HISTORY path — it returns every amendment/withdrawal event verbatim. Every
// renderer + status derivation must consume `resolveFeedback(readRepliesRaw(...))`
// instead, so a withdrawn/amended reply never shows stale (see resolveFeedback).
export function readRepliesRaw(path = REPLIES_PATH, sinceTs = null) {
  if (!existsSync(path)) return [];
  const all = readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  return sinceTs ? all.filter((r) => r.ts > sinceTs) : all;
}

// A reply is WITHDRAWN when the human dropped it (either an explicit `withdrawn`
// flag or the "withdrawn" verdict). A withdrawal anywhere in a root's chain drops
// the whole chain — it is a genuine "un-say that", sticky even under a later amend.
function isWithdrawn(r) {
  return r.withdrawn === true || r.verdict === "withdrawn";
}

// Chase a reply's `amends` pointer back to the ROOT reply (the earliest link with
// no `amends`). A legacy no-id row is its own root. A cycle (a target already
// followed in THIS chase) or a dangling target fails SAFE: the reply becomes its
// own root. Never throws. Returns the root reply OBJECT (stable grouping key).
function rootOf(reply, byId) {
  let cur = reply;
  const seen = new Set();
  while (cur.amends != null && cur.amends !== "") {
    if (seen.has(cur.amends)) return reply; // cycle -> self-root
    seen.add(cur.amends);
    const next = byId.get(cur.amends);
    if (!next) return reply; // orphan (missing target) -> self-root
    cur = next;
  }
  return cur;
}

// Fold the append-only reply log into the ONE CANONICAL consumer view: exactly one
// effective entry per amendment ROOT (latest-by-append-order wins its content),
// with any root that was withdrawn anywhere in its chain dropped entirely. Legacy
// rows (no id/amends) pass through unchanged, each its own root — purely additive,
// zero migration. Pure; never throws. This — never the raw log — is what feeds
// deriveStatus, the session/round/page renderers, feedback(), the unread count,
// and the "Your feedback" page.
export function resolveFeedback(replies = []) {
  const rows = Array.isArray(replies) ? replies : [];
  const byId = new Map();
  for (const r of rows) if (r && r.id != null && r.id !== "") byId.set(r.id, r);
  const groups = new Map(); // root reply object -> [members in append order]
  for (const r of rows) {
    if (!r) continue;
    const root = rootOf(r, byId);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  }
  const out = [];
  for (const members of groups.values()) {
    if (members.some(isWithdrawn)) continue; // a withdrawal anywhere drops the root
    out.push(members[members.length - 1]); // effective = latest by append order
  }
  return out;
}

// --- unread cursor --------------------------------------------------------
// Per-machine reading state (gitignored): the last reply `ts` the agent has
// processed. --unread lists only newer replies; --mark-read advances the
// cursor; --unread-banner is what the SessionStart hook prints (silent at 0).
export const CURSOR_PATH = COMPANION_CURSOR;

export function readCursor(path = CURSOR_PATH) {
  if (!existsSync(path)) return null;
  const ts = readFileSync(path, "utf8").trim();
  return ts || null;
}

// The unread inbox = the RESOLVED feedback whose effective entry is newer than the
// cursor. Resolving over the FULL log (not a pre-filtered slice) keeps amendment
// chains intact and drops withdrawn roots, so a withdrawn/amended reply no longer
// lingers as "unread". The cursor still tracks raw-log position (markRead).
export function readUnread(repliesPath = REPLIES_PATH, cursorPath = CURSOR_PATH) {
  const cursor = readCursor(cursorPath);
  const resolved = resolveFeedback(readRepliesRaw(repliesPath));
  return cursor ? resolved.filter((r) => r.ts > cursor) : resolved;
}

export function markRead(
  cursorPath = CURSOR_PATH,
  repliesPath = REPLIES_PATH,
  now = () => new Date().toISOString(),
) {
  const all = readRepliesRaw(repliesPath);
  const last = all.length ? all[all.length - 1].ts : now();
  mkdirSync(dirname(cursorPath), { recursive: true });
  writeFileSync(cursorPath, last + "\n");
  return last;
}

// CLI: `node .playdreams/scripts/decision-companion.mjs --summary [path]`
//      `--replies [sinceTs]` | `--unread` | `--unread-banner` | `--mark-read`
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  if (process.argv.includes("--summary")) {
    const pathArg = process.argv.find((a, i) => i >= 2 && !a.startsWith("--"));
    console.log(JSON.stringify(summarize(pathArg ?? COMPANION_PATH), null, 2));
  } else if (process.argv.includes("--replies")) {
    // node decision-companion.mjs --replies [sinceTs] -> the RAW human inbox as JSON
    // (audit/history; unfolded). --unread returns the resolved (folded) set.
    const since = process.argv.find((a, i) => i >= 2 && !a.startsWith("--")) ?? null;
    console.log(JSON.stringify(readRepliesRaw(REPLIES_PATH, since), null, 2));
  } else if (process.argv.includes("--unread")) {
    console.log(JSON.stringify(readUnread(), null, 2));
  } else if (process.argv.includes("--unread-banner")) {
    const n = readUnread().length;
    if (n > 0)
      console.log(
        `[companion] ${n} unread human repl${n === 1 ? "y" : "ies"} — read: node .playdreams/scripts/decision-companion.mjs --unread (then --mark-read after acting on them)`,
      );
  } else if (process.argv.includes("--mark-read")) {
    console.log(`[companion] replies cursor -> ${markRead()}`);
  } else if (process.argv[2] === "ack" || process.argv[2] === "answer") {
    // node decision-companion.mjs ack --agent jen --scope session:hud-7 [--applied-in "Round 8"] --message "..."
    const argv = process.argv.slice(2);
    const flag = (n) => {
      const i = argv.indexOf(`--${n}`);
      return i >= 0 ? argv[i + 1] : undefined;
    };
    const stored = appendAgentEvent({
      type: argv[0],
      agent: flag("agent"),
      scope: flag("scope"),
      ref: flag("ref"),
      inReplyTo: flag("in-reply-to"),
      message: flag("message"),
      appliedIn: flag("applied-in"),
    });
    console.log(`[companion] ${stored.type} -> ${stored.scope}`);
  }
}
