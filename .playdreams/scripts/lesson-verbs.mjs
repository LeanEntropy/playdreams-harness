// THE LESSON CLI'S VERBS — one function per command, each returning `{ lines, verdict }`.
// Split out of lesson-propose.mjs, which is now the thin CLI (arg parsing + dispatch): a command
// table is the shape a new verb is added to without touching the parser. Candidate AUTHORING
// (`add`) lives one level down again, in lesson-add.mjs; the DECIDING verbs (approve,
// publish) in lesson-verbs-approve.mjs. Every export lesson-propose.mjs re-exports is still
// importable from there, so no existing call site moved.
import { addCandidate, renderCandidateDiff } from "./lesson-add.mjs";
import { reject, rollback } from "./lesson-apply.mjs";
import { recordPreview } from "./lesson-approve.mjs";
import {
  AGENT_LESSON_KIND,
  appendAudit,
  pendingCandidates,
  pendingEvents,
  readCandidate,
  readCandidates,
  readLedger,
} from "./lesson-events.mjs";
import { showCandidate } from "./lesson-routes.mjs";
import { approveVerb, one, publishVerb, UNIT } from "./lesson-verbs-approve.mjs";
import { inHarnessDevRepo } from "./lib/dev-repo.mjs";
import { knowledgeRoles } from "./lib/roles.mjs";
import { closeGap, isGapCandidate, openGaps, showGap } from "./skill-gap.mjs";
import { unverifiable, verdict } from "./verdict.mjs";

export { one, UNIT };

const clean = (s) => String(s ?? "").trim();

// ── the verbs: `(root, { id, flags })` -> `{ lines, verdict }`; a refusal throws (CLI: `fail`, exit 1) ──

function events(root) {
  const all = readLedger(root);
  const ev = pendingEvents(root);
  const lines = ev.length ? [] : ["[lessons] no un-distilled events"];
  for (const e of ev) lines.push(`${e.id}  ${e.ts}${e.notes ? `  notes: ${e.notes}` : ""}`);
  // A project that never stamps gates or sets features still has dispatch edges (staging records
  // one per dispatch that emitted a lesson line): /learn starts from them and the session evidence.
  const dispatches = all.filter((e) => e.kind === "proposal").slice(-20);
  if (dispatches.length) {
    lines.push(`dispatch edges (last ${dispatches.length}, staged automatically):`);
    for (const e of dispatches) lines.push(`  ${e.name}  ${e.ts}`);
  }
  const unit = "source event(s)";
  return {
    lines,
    verdict: all.length
      ? verdict({
          status: "pass",
          checked: all.length,
          of: all.length,
          unit,
          detail: `${ev.length} un-distilled`,
        })
      : unverifiable(
          "no source events in the ledger yet — a gate stamp or a feature step records one; /learn continues from the session's own evidence",
          { unit },
        ),
  };
}

function list(root) {
  const all = readCandidates(root);
  const lines = all.length ? [] : ["[lessons] no candidates"];
  for (const c of all)
    lines.push(`${c.id}  [${c.status}]  ${c.role} -> ${c.destination}  (${c.event})`);
  const n = pendingCandidates(root).length;
  if (n)
    lines.push(
      `${n} pending — publish (Companion, human-verified) | approve <id> --by <owner> | reject <id> --reason "…"`,
    );
  // Accepted is NOT done for a skill gap: nothing was written, and only `close` proves a file.
  const open = openGaps(root).length;
  if (open)
    lines.push(`${open} accepted skill gap(s) not yet authored — close <id> --authored <path>`);
  return {
    lines,
    verdict: all.length
      ? verdict({
          status: "pass",
          checked: all.length,
          of: all.length,
          unit: UNIT,
          detail: `${n} pending`,
        })
      : unverifiable("no lesson candidates yet — /learn proposes them", { unit: UNIT }),
  };
}

/** `show` is the REVIEW step: it records the hash of exactly what it displayed (lesson-approve.mjs). */
function show(root, { id }) {
  const c = readCandidate(root, id);
  if (!c) throw new Error(`no lesson candidate "${id}"`);
  const lines = isGapCandidate(c)
    ? [showGap(c)]
    : [showCandidate(c), "", "diff an approval applies:", renderCandidateDiff(root, c)];
  // An agent lesson's showing is the Stop-hook ask (it records the preview); `show` stays read-only.
  const hash = c.kind === AGENT_LESSON_KIND ? null : recordPreview(root, id);
  if (hash) lines.push(`preview ${hash.slice(0, 12)} recorded — approve is bound to this diff`);
  return { lines, verdict: one(id, c.status) };
}

function add(root, { flags }) {
  const { candidate, path, diff } = addCandidate(root, flags);
  return {
    lines: [
      `[lessons] proposed ${candidate.id} -> ${candidate.destination} (owner: ${candidate.owner}); file: ${path}`,
      "diff an approval applies:",
      diff,
      `review: node .playdreams/scripts/lesson-propose.mjs publish ${candidate.id}   (Companion, human-verified)`,
      `    or: node .playdreams/scripts/lesson-propose.mjs show ${candidate.id} && … approve ${candidate.id} --by ${candidate.owner}`,
    ],
    verdict: one(candidate.id, "proposed — nothing applied"),
  };
}

function close(root, { id, flags }) {
  const r = closeGap(root, id, { authored: flags.authored });
  return {
    lines: [`[skill-gap] closed ${id} — authored at ${r.authored}, projection in sync`],
    verdict: one(id, `closed (${r.authored})`),
  };
}

function rejectVerb(root, { id, flags }) {
  reject(root, id, { by: flags.by, reason: flags.reason });
  return { lines: [`[lessons] rejected ${id}`], verdict: one(id, "rejected") };
}

function rollbackVerb(root, { id, flags }) {
  const r = rollback(root, id, { by: flags.by });
  return {
    lines: [`[lessons] rolled back ${id}: ${r.destination} restored (${r.restored})`],
    verdict: one(id, `rolled back (${r.restored})`),
  };
}

function dismissEvent(root, { id, flags }) {
  if (!clean(flags.reason)) throw new Error("dismiss-event needs --reason");
  if (!readLedger(root).some((e) => e.id === id))
    throw new Error(`event "${id}" is not in the ledger`);
  appendAudit(root, { event: id, action: "dismissed", reason: String(flags.reason) });
  return { lines: [`[lessons] dismissed event ${id}`], verdict: one(id, "event dismissed") };
}

// `agent-lessons` — the lesson candidates an older harness left, with role, status, proof and flags.
// READ-ONLY: it changes no file.
function agentLessons(root) {
  const items = readCandidates(root).filter((c) => c.kind === AGENT_LESSON_KIND);
  const lines = items.length ? [] : ["[lessons] no agent lessons"];
  for (const c of items) {
    const flags = c.flags?.length ? `  flags=${c.flags.join(",")}` : "";
    lines.push(`${c.id}  ${c.role}  ${c.status}  proof=${c.proof}${flags}  ${c.lesson}`);
  }
  return {
    lines,
    verdict: items.length
      ? verdict({ status: "pass", checked: items.length, of: items.length, unit: UNIT })
      : unverifiable("no agent lessons in this project yet", { unit: UNIT }),
  };
}

// NO CLI VERB DECIDES AN AGENT LESSON an older harness left as a candidate: what had proof is in the
// role's project memory. `rollback` stays open to withdraw an applied one locally.
const DECIDING = ["approve", "reject", "publish", "close"];
const refuseAgentLesson = (name, fn) => (root, args) => {
  const c = args?.id ? readCandidate(root, args.id) : null;
  if (c?.kind === AGENT_LESSON_KIND)
    throw new Error(
      `${name} refused: ${c.id} is an agent lesson — nobody decides it; list it with agent-lessons, withdraw it locally with rollback`,
    );
  return fn(root, args);
};

const TABLE = {
  events,
  list,
  "agent-lessons": agentLessons,
  show,
  add,
  publish: publishVerb,
  approve: approveVerb,
  close,
  reject: rejectVerb,
  rollback: rollbackVerb,
  "dismiss-event": dismissEvent,
};
// PROJECTS NEVER ASK THEIR USERS ABOUT LESSONS. Outside the dev repo (lib/dev-repo.mjs — not the
// one-file inHarnessRepo probe) nothing lesson-shaped is put in front of the project's user: a persona
// lesson is a project memory entry (refused here with that pointer), a harness/architect lesson is filed in
// the harness owner's insight queue at once (lib/lesson-route-owner.mjs), and every deciding verb —
// publish, approve, close — refuses for every role, skill gaps included.
const PERSONA_ROLES = knowledgeRoles();
const ASKING = ["add", "publish", "approve", "close"];
const AUTOMATIC =
  'store it in the role\'s project memory: node .playdreams/scripts/agent-memory.mjs add --role <role> --rule "<rule>" (--quote "<the owner\'s words>" | --proof <ref>)';
const NEVER_ASKS =
  "a game project never asks its user about a lesson: proven ones are kept in the project memory by themselves; only the harness dev repo decides by hand";
const refuseQuestionInProject = (name, fn) => (root, args) => {
  if (inHarnessDevRepo(root)) return fn(root, args);
  if (name !== "add") throw new Error(`${name} refused: ${NEVER_ASKS}`);
  if (PERSONA_ROLES.includes(clean(args?.flags?.role)))
    throw new Error(`add refused: ${NEVER_ASKS}; ${AUTOMATIC}`);
  const { candidate } = addCandidate(root, args.flags); // refusals stay synchronous
  return (async () => {
    const { routeToOwner } = await import("./lib/lesson-route-owner.mjs");
    const r = await routeToOwner(root, candidate);
    return {
      lines: [`[lessons] ${candidate.id} routed to the harness owner: ${r.to}`],
      verdict: one(candidate.id, "routed — nobody in the project is asked"),
    };
  })();
};

export const VERBS = Object.fromEntries(
  Object.entries(TABLE).map(([k, fn]) => {
    const f = ASKING.includes(k) ? refuseQuestionInProject(k, fn) : fn;
    return [k, DECIDING.includes(k) ? refuseAgentLesson(k, f) : f];
  }),
);
