// THE LESSON CLI'S VERBS — one function per command, each returning `{ lines, verdict }`.
// Split out of lesson-propose.mjs, which is now the thin CLI (arg parsing + dispatch): a command
// table is the shape a new verb is added to without touching the parser. Candidate AUTHORING
// (`add`) lives one level down again, in lesson-add.mjs; the DECIDING verbs (approve, promote,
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
import { missingEntries, reconcile } from "./lesson-reconcile.mjs";
import { showCandidate } from "./lesson-routes.mjs";
import { approveVerb, one, promoteVerb, publishVerb, UNIT } from "./lesson-verbs-approve.mjs";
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

// Re-append approved persona-log entries a lost write dropped (lesson-reconcile.mjs). `--dry-run`
// reports only. Missing entries left over are `fail`; nothing approved to check is `unverifiable`.
function reconcileVerb(root, { flags }) {
  const dryRun = flags["dry-run"] !== undefined;
  const r = reconcile(root, { dryRun });
  const unit = "approved persona-log lesson(s)";
  if (!r.checked)
    return {
      lines: ["[lessons] no approved persona-log lessons to reconcile"],
      verdict: unverifiable(
        "no approved persona-log lessons yet — nothing to check the logs against",
        {
          unit,
        },
      ),
    };
  const lines = r.missing.map((m) => `missing ${m.id} -> ${m.destination}`);
  for (const id of r.restored) lines.push(`restored ${id}`);
  if (!lines.length) lines.push("[lessons] every approved persona-log entry is present");
  const left = dryRun ? r.missing.length : missingEntries(root).length;
  const n = { checked: r.checked, of: r.checked, unit };
  return {
    lines,
    verdict: left
      ? verdict({
          status: "fail",
          ...n,
          reason: `${left} approved entr${left === 1 ? "y is" : "ies are"} missing from the log — run: lesson-propose.mjs reconcile`,
        })
      : verdict({ status: "pass", ...n, detail: `${r.restored.length} restored` }),
  };
}

// `agent-lessons` — every agent lesson with its role, status, proof, flags, whether it may be sent
// (or why not) and its shared state. READ-ONLY: it changes no file.
function agentLessons(root) {
  const items = readCandidates(root).filter((c) => c.kind === AGENT_LESSON_KIND);
  const lines = items.length ? [] : ["[lessons] no agent lessons"];
  for (const c of items) {
    const send = c.kb?.sendable ? "sendable" : `local-only (${(c.kb?.reasons ?? []).join("; ")})`;
    const flags = c.flags?.length ? `  flags=${c.flags.join(",")}` : "";
    lines.push(
      `${c.id}  ${c.role}  ${c.status}  proof=${c.proof}${flags}  ${send}  shared=${c.shared?.state ?? "-"}  ${c.lesson}`,
    );
  }
  return {
    lines,
    verdict: items.length
      ? verdict({ status: "pass", checked: items.length, of: items.length, unit: UNIT })
      : unverifiable("no agent lessons in this project yet", { unit: UNIT }),
  };
}

// NO CLI VERB DECIDES AN AGENT LESSON. The harness applies it automatically after its checks
// (lesson-offer.mjs applyStaged); the owner's review in harness-dev is the only human gate. Every
// deciding verb refuses one; `rollback` stays open to withdraw an applied one locally.
const DECIDING = ["approve", "reject", "promote", "publish", "close"];
const refuseAgentLesson = (name, fn) => (root, args) => {
  const c = args?.id ? readCandidate(root, args.id) : null;
  if (c?.kind === AGENT_LESSON_KIND)
    throw new Error(
      `${name} refused: ${c.id} is an agent lesson — the harness applies it automatically after its checks; list it with agent-lessons, withdraw it locally with rollback`,
    );
  return fn(root, args);
};

// `stage --transcripts --since <YYYY-MM-DD> [--dry-run] [--projects-dir <dir>]` — replay the
// subagent messages in this project's Claude Code transcripts through the automatic staging path
// (lib/lesson-backfill.mjs). Nobody is asked; nothing is decided here. The flags are checked
// synchronously (a refusal throws like every verb's); the replay is a Promise the CLI awaits.
function stageVerb(root, { flags }) {
  if (flags.transcripts === undefined)
    throw new Error("stage needs --transcripts --since <YYYY-MM-DD> [--dry-run]");
  const since = clean(flags.since);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(since)))
    throw new Error("stage --transcripts needs --since <YYYY-MM-DD>");
  return replay(root, flags, since);
}

async function replay(root, flags, since) {
  const dryRun = flags["dry-run"] !== undefined;
  const { backfill } = await import("./lib/lesson-backfill.mjs");
  const r = await backfill(root, {
    since,
    dryRun,
    ...(flags["projects-dir"] ? { projectsDir: String(flags["projects-dir"]) } : {}),
  });
  const scanned = `${r.agents} subagent transcript(s), ${r.messages} marked message(s) since ${since}`;
  const lines = dryRun
    ? [
        `[lessons] dry run: ${scanned}; ${r.wouldStage} lesson(s) would be staged, ${r.refused} line(s) refused, ${r.undated} undated record(s) skipped`,
      ]
    : [
        `[lessons] ${scanned}: staged ${r.staged}, upgraded ${r.upgraded}, marks ${r.marks}, refused ${r.refused}, undated ${r.undated}`,
      ];
  const unit = "subagent transcript(s)";
  return {
    lines,
    verdict: r.agents
      ? verdict({ status: "pass", checked: r.agents, of: r.agents, unit })
      : unverifiable(`no subagent transcript with a lesson line since ${since}`, { unit }),
  };
}

const TABLE = {
  events,
  stage: stageVerb,
  list,
  "agent-lessons": agentLessons,
  show,
  add,
  publish: publishVerb,
  approve: approveVerb,
  promote: promoteVerb,
  close,
  reject: rejectVerb,
  rollback: rollbackVerb,
  "dismiss-event": dismissEvent,
  reconcile: reconcileVerb,
};
// PROJECTS NEVER ASK THEIR USERS ABOUT LESSONS. Outside the dev repo (lib/dev-repo.mjs — not the
// one-file inHarnessRepo probe) nothing lesson-shaped is put in front of the project's user: a persona
// lesson is a `lesson:` line (refused here with that pointer), a harness/architect lesson is filed in
// the harness owner's insight queue at once (lib/lesson-route-owner.mjs), and every deciding verb —
// publish, approve, promote, close — refuses for every role, skill gaps included.
const PERSONA_ROLES = knowledgeRoles();
const ASKING = ["add", "publish", "approve", "promote", "close"];
const AUTOMATIC =
  "end the message with a `lesson: [<kind> <kb-scope>] <claim>` line instead (_lessons.md) — code stages, checks and applies it";
const NEVER_ASKS =
  "a game project never asks its user about a lesson — it reaches the harness owner automatically (lesson lines, the insight queue); only the harness dev repo decides by hand";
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
