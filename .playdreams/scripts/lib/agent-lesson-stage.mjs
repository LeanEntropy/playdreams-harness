// THE `lesson:` / `used:` / `wrong:` LINES of one message. Three capture points call stageLessons:
// log-dispatch.mjs (a foreground Task|Agent result), ownership-grant.mjs at SubagentStop (any
// subagent's final message) and stop-dispatch.mjs (the main session's final text). It prints nothing
// and never throws.
//
//   lesson:  with proof (lib/agent-memory-proof.mjs), it becomes an entry in the owning role's project
//            memory (attribution: lesson-attribution.mjs). Proof still open (its feature or gate is in
//            work): it waits and is not delivered. No proof: counted, not stored. Never a log entry,
//            never a candidate for the shared knowledge.
//   wrong:   switches that memory entry, log section or shared record off in this project at once.
//   used:    a local mark for lesson-report.mjs.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { appendFeedback } from "./agent-feedback.mjs";
import { parseAgentLines } from "./agent-lesson-line.mjs";
import { append, appendMark, MARKS, readLines, WITHHELD } from "./agent-lesson-store.mjs";
import { addEntry, isPractice, roleOfId, switchOff } from "./agent-memory.mjs";
import { lineProof } from "./agent-memory-proof.mjs";
import { resolveProjectEngine } from "./game-dir-config.mjs";
import { attribute } from "./lesson-attribution.mjs";
import { reserve } from "./lesson-claims.mjs";
import { liveAttribution } from "./persona-rev.mjs";
import { matchRoleId, personaIds } from "./roles.mjs";

// Dropped-line counts (no text). Not under var/lessons/, where every .json is a candidate.
export const STAGE_STATS = `${STATE_DIR}/lesson-stage-stats.json`;

/** Write `fn`'s record under `claim`: complete on success, release on a failure (then rethrow). */
function underClaim(claim, fn) {
  try {
    fn();
  } catch (e) {
    claim.release(); // a handled failure never orphans the record
    throw e;
  }
  claim.complete(); // only once the record it guards is on disk
}

// A persona's `wrong:` mark is also an agent-self feedback row (agent base/role-layer plan 10.1),
// attributed to the persona's live revision. Context only (weight 0). Never throws.
function wrongFeedback(root, subagentType, m, { fsLike, now }) {
  const role = matchRoleId(subagentType, { ids: personaIds() });
  if (!role) return;
  const attribution = liveAttribution(role, { root, fsLike });
  appendFeedback(
    { role, kind: "lesson-wrong", deliverable: "lesson", ref: m.id, attribution },
    { root, fsLike, now },
  );
}

export { CLAIMS_DIR, reserve } from "./lesson-claims.mjs";

export function bumpStats(root, dropped, fsLike) {
  const keys = Object.keys(dropped).filter((k) => dropped[k]);
  if (!keys.length) return;
  const p = join(root, STAGE_STATS);
  let s = {};
  try {
    s = JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    s = {};
  }
  for (const k of keys) s[k] = (Number(s[k]) || 0) + dropped[k];
  fsLike.mkdirSync(join(root, STATE_DIR), { recursive: true });
  fsLike.writeFileSync(p, `${JSON.stringify(s)}\n`);
}

/**
 * Record each refused `lesson:` line once in withheld.jsonl — `{ fingerprint: "line:<sha1-16>",
 * reason: "line refused: <code>", stage: "parse" }`, never the text — and return the codes newly
 * recorded. Same line, same reason (a resumed agent repeating itself) -> recorded once.
 */
export function recordRefusals(root, refused, { source, fsLike, now }) {
  if (!refused.length) return [];
  const seen = new Set(
    readLines(root, WITHHELD, fsLike).map((w) => `${w.fingerprint}\n${w.reason}`),
  );
  const fresh = [];
  for (const r of refused) {
    const fingerprint = `line:${createHash("sha1").update(r.line).digest("hex").slice(0, 16)}`;
    const reason = `line refused: ${r.reason}`;
    if (seen.has(`${fingerprint}\n${reason}`)) continue;
    seen.add(`${fingerprint}\n${reason}`);
    const claim = reserve(root, "refusal", `${fingerprint}\n${reason}`, fsLike);
    if (!claim) continue;
    underClaim(claim, () =>
      append(root, WITHHELD, { fingerprint, reason, stage: "parse", source, at: now() }, fsLike),
    );
    fresh.push(r.reason);
  }
  return fresh;
}

// One lesson line -> `{ id }`, `{ waiting: id }` or `{ drop }`.
function storeLesson(root, l, { source, subagentType, session, fsLike, now }) {
  const p = lineProof(root, l.ev, { session, fsLike });
  if (!p) return { drop: "unproven" };
  const projectEngine = resolveProjectEngine(root);
  const who = attribute({
    source,
    subagentType,
    claim: l.claim,
    projectEngine,
    lineEngine: l.engine,
  });
  if (who.drop) return who;
  const [unit, id] = l.ev.split(/:(.*)/s);
  const r = addEntry(
    root,
    {
      role: who.role,
      kind: unit === "gate" ? "decision" : "failed",
      rule: l.claim,
      where: {
        for: l.for,
        ...(unit === "gate" ? {} : { feature: id }),
        ...(who.engine === "any" ? {} : { engine: who.engine }),
      },
      ...p,
      status: p.waiting ? "waiting" : "active",
    },
    { fsLike, now },
  );
  if (r.noop) return { drop: "duplicate" };
  return p.waiting ? { waiting: r.id } : r;
}

function applyWrong(root, m, fsLike, now) {
  try {
    if (!roleOfId(m.id)) return;
    switchOff(root, m.rev ? `${m.id}@${m.rev}` : m.id, m.reason, { fsLike, now });
  } catch {
    /* a busy file: the CLI (agent-memory.mjs wrong) still does it */
  }
}

/** Store every lesson and mark in `text`. `{ staged: [ids], waiting: [ids], marks, dropped }`. */
export async function stageLessons({
  root,
  source,
  subagentType = "",
  text,
  edge,
  session = "",
  now = () => new Date().toISOString(),
  fsLike = nodeFs,
}) {
  const out = { staged: [], waiting: [], marks: 0, dropped: {} };
  const drop = (k) => {
    out.dropped[k] = (out.dropped[k] ?? 0) + 1;
  };
  try {
    if (isPractice(root)) return out;
    const { lessons, marks, refused } = parseAgentLines(text);
    const fresh = recordRefusals(root, refused, { source, fsLike, now });
    if (fresh.length) {
      out.refused = fresh;
      for (const r of fresh) drop(`refused:${r}`);
    }
    // One dispatch can reach staging more than once (foreground: PostToolUse and SubagentStop; a
    // resumed agent: every SubagentStop). A mark lands once per edge.
    const markKey = (m) => `${m.edge}|${m.mark}|${m.id}`;
    const seenMarks = new Set(
      marks.length
        ? readLines(root, MARKS, fsLike)
            .filter((m) => m.edge)
            .map(markKey)
        : [],
    );
    for (const m of marks) {
      if (m.mark === "wrong") applyWrong(root, m, fsLike, now);
      // A mark is for shared records and needs its `ev=`; project memory keeps its own record.
      if (/^(M|LOG)-/.test(m.id) || (m.mark === "wrong" && !m.ev)) continue;
      if (seenMarks.has(markKey({ ...m, edge }))) continue;
      const claim = reserve(root, "mark", markKey({ ...m, edge }), fsLike);
      if (!claim) continue;
      underClaim(claim, () => appendMark(root, { ...m, source, edge }, { fsLike, now }));
      out.marks++;
      if (m.mark === "wrong") wrongFeedback(root, subagentType, m, { fsLike, now });
    }
    for (const l of lessons) {
      const r = storeLesson(root, l, { source, subagentType, session, fsLike, now });
      if (r.drop) drop(r.drop);
      else if (r.waiting) out.waiting.push(r.waiting);
      else out.staged.push(r.id);
    }
    bumpStats(root, out.dropped, fsLike);
  } catch {
    /* staging never fails the hook */
  }
  return out;
}
