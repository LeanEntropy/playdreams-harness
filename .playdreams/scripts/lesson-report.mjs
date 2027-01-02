#!/usr/bin/env node
// THE ANTI-RUBBER-STAMP VIEW of the lesson channel: proposed vs approved vs rejected per role and
// per session, from `kind:"lesson"` telemetry rows. ADVISORY ONLY — it gates nothing.
//   node .playdreams/scripts/lesson-report.mjs [--root <dir>]     # or: telemetry-report.mjs --lessons
//
// The "stop" signal is a rising proposal rate against a flat acceptance rate. It is printed as
// one line when, over the last ACCEPTANCE_WINDOW proposals that received a decision, fewer than
// ACCEPTANCE_FLOOR were approved: below one-in-two, every candidate costs its owner a full read
// and a decision for less than an even chance of a lesson — the distiller is producing faster
// than the owners agree, which is exactly the state in which owners start approving to clear the
// queue. A minimum of MIN_DECIDED decisions keeps a single early rejection from firing it. The
// mirror case — many decisions and not one rejection — is printed too: a queue nobody ever
// declines is being cleared, not read.
//
// The automatic agent-lesson path (applied / sent / withheld / local-only / rolled-back, per role, proof
// class and flag, staging drops and usage marks) is printed after it from local files only:
// lib/agent-lesson-report.mjs.
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { HARNESS_ROOT } from "./paths.mjs";
import { table } from "./telemetry-report.mjs";

export const ACCEPTANCE_WINDOW = 20;
export const ACCEPTANCE_FLOOR = 0.5;
export const MIN_DECIDED = 5;
export const RUBBER_STAMP_MIN = 10;

// A skill-gap row rides the SAME telemetry kind with `subkind:"skill-gap"`, and is excluded from
// the lesson tables: mixing the two would blur the one number each is for.
const isLesson = (e) => e?.kind === "lesson" && typeof e.action === "string" && !e.subkind;
const isGap = (e) => e?.kind === "lesson" && e.subkind === "skill-gap";
const ACTIONS = ["proposed", "approved", "rejected", "rolled-back"];
const GAP_ACTIONS = ["proposed", "approved", "rejected", "closed"];

function tally(events, key) {
  const by = new Map();
  for (const e of events) {
    if (!isLesson(e)) continue;
    const k = e[key] || "-";
    if (!by.has(k)) by.set(k, Object.fromEntries(ACTIONS.map((a) => [a, 0])));
    const row = by.get(k);
    if (a_ok(e.action)) row[e.action]++;
  }
  return [...by.entries()].sort(
    (a, b) => b[1].proposed - a[1].proposed || a[0].localeCompare(b[0]),
  );
}
const a_ok = (a) => ACTIONS.includes(a);

/** The last `window` proposals with a decision, as { decided, approved, rejected }. */
export function acceptance(events, { window = ACCEPTANCE_WINDOW } = {}) {
  const rows = events.filter(isLesson);
  const decision = new Map();
  for (const e of rows)
    if (e.action === "approved" || e.action === "rejected") decision.set(e.id, e.action);
  const proposals = rows.filter((e) => e.action === "proposed").slice(-window);
  const decided = proposals.filter((p) => decision.has(p.id));
  const approved = decided.filter((p) => decision.get(p.id) === "approved").length;
  return {
    window,
    proposed: proposals.length,
    decided: decided.length,
    approved,
    rejected: decided.length - approved,
  };
}

/** The advisory line(s), or none. */
export function acceptanceAdvisory(events, opts = {}) {
  const a = acceptance(events, opts);
  const out = [];
  if (a.decided >= MIN_DECIDED && a.approved / a.decided < ACCEPTANCE_FLOOR)
    out.push(
      `[lessons] ADVISORY: of the last ${a.decided} decided proposals only ${a.approved} were approved (${Math.round((100 * a.approved) / a.decided)}% < ${Math.round(100 * ACCEPTANCE_FLOOR)}%) — the distiller is proposing faster than owners agree; stop and tighten what /learn proposes before adding more.`,
    );
  if (a.decided >= RUBBER_STAMP_MIN && a.rejected === 0)
    out.push(
      `[lessons] ADVISORY: ${a.decided} decisions and not one rejection — check that approvals are read, not cleared.`,
    );
  return out;
}

/**
 * The skill-gap channel's own counts. `accepted` here means accepted-and-not-yet-authored plus
 * closed — the two are printed apart on purpose, because an accepted gap nobody authored is the
 * state this whole verb exists to keep visible.
 */
export function gapCounts(events) {
  const out = Object.fromEntries(GAP_ACTIONS.map((a) => [a, 0]));
  for (const e of events) if (isGap(e) && e.action in out) out[e.action]++;
  return { ...out, open: Math.max(0, out.approved - out.closed) };
}

export function renderGaps(events) {
  const g = gapCounts(events);
  const decided = g.approved + g.rejected;
  const ratio = decided ? `${Math.round((100 * g.approved) / decided)}% accepted` : "none decided";
  return [
    `skill gaps: ${g.proposed} proposed, ${g.approved} accepted, ${g.rejected} rejected, ${g.closed} closed (${ratio})`,
    ...(g.open
      ? [`[lessons] ${g.open} accepted skill gap(s) NOT YET AUTHORED — accepted is not live`]
      : []),
  ];
}

/**
 * Approvals by SOURCE. `cli` is trust-on-invocation (`--by`, any process can pass it);
 * `companion` is human-verified (a reply id in the Companion inbox). Rows predating the field
 * are counted as cli — that is what they were.
 */
export function approvalsBySource(events) {
  const out = { cli: 0, companion: 0 };
  for (const e of events)
    if (isLesson(e) && e.action === "approved")
      out[e.source === "companion" ? "companion" : "cli"]++;
  return out;
}

export function renderLessons(events) {
  const rowsFor = (key, label) =>
    table(
      [label, ...ACTIONS],
      tally(events, key).map(([k, r]) => [k, ...ACTIONS.map((a) => r[a])]),
    );
  const a = acceptance(events);
  const s = approvalsBySource(events);
  return [
    "LESSON CHANNEL — ADVISORY. Proposed vs approved vs rejected; nothing here gates anything.",
    "",
    "per role",
    rowsFor("role", "role"),
    "",
    "per session",
    rowsFor("session", "session"),
    "",
    `last ${a.window} proposals: ${a.proposed} proposed, ${a.decided} decided, ${a.approved} approved, ${a.rejected} rejected`,
    `approvals by source: cli ${s.cli} (trust-on-invocation), companion ${s.companion} (human-verified)`,
    ...acceptanceAdvisory(events),
    "",
    ...renderGaps(events),
  ].join("\n");
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const root = i >= 0 && argv[i + 1] ? argv[i + 1] : HARNESS_ROOT;
  const { readEvents } = await import("./telemetry.mjs");
  const { join } = await import("node:path");
  const { TELEMETRY_LOG } = await import("./paths.mjs");
  console.log(renderLessons(readEvents(join(root, TELEMETRY_LOG))));
  const { renderAgentLessons } = await import("./lib/agent-lesson-report.mjs");
  console.log(`
${renderAgentLessons(root)}`);
}
