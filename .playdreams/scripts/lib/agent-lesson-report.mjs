// THE LOCAL COUNTS for agent lessons — LOCAL FILES ONLY: it reads no telemetry and sends nothing.
// Lines dropped at staging per reason; used / wrong / confirms / moved marks per record; and the
// lesson candidates an older harness left, applied or rolled back, per role, proof class (proven vs
// unproven) and flag. A lesson with proof lives in the role's project memory (lib/agent-memory.mjs).
import nodeFs from "node:fs";
import { join } from "node:path";
import { STAGE_STATS } from "./agent-lesson-stage.mjs";
import { AGENT_KIND, agentCandidates, MARKS, readLines } from "./agent-lesson-store.mjs";

const STATES = ["applied", "rolled-back"];
const MARK_KINDS = ["used", "wrong", "confirms", "moved"];
const zero = () => Object.fromEntries(STATES.map((s) => [s, 0]));
const proofClass = (p) => (p && p !== "unproven" ? "proven" : "unproven");

/** Every count the report prints, from the project's local files. Never throws. */
export function agentLessonCounts(root, { fsLike = nodeFs } = {}) {
  const read = (rel) => {
    try {
      return readLines(root, rel, fsLike);
    } catch {
      return [];
    }
  };
  const byRole = {};
  const byProof = { proven: zero(), unproven: zero() };
  const byFlag = {};
  const bump = (state, { role, proof, flags }) => {
    const r = role ?? "-";
    byRole[r] ??= zero();
    byRole[r][state]++;
    byProof[proofClass(proof)][state]++;
    for (const f of flags ?? []) {
      byFlag[f] ??= zero();
      byFlag[f][state]++;
    }
  };
  let all = [];
  try {
    all = agentCandidates(root, { fsLike }).filter((c) => c.kind === AGENT_KIND);
  } catch {
    /* no candidates */
  }
  for (const c of all) if (STATES.includes(c.status)) bump(c.status, c);
  let dropped = {};
  try {
    dropped = JSON.parse(fsLike.readFileSync(join(root, STAGE_STATS), "utf8")) ?? {};
  } catch {
    dropped = {};
  }
  const marks = {};
  for (const m of read(MARKS)) {
    const key = m.id ?? m.fingerprint;
    if (!key || !MARK_KINDS.includes(m.mark)) continue;
    marks[key] ??= Object.fromEntries(MARK_KINDS.map((k) => [k, 0]));
    marks[key][m.mark]++;
  }
  return { byRole, byProof, byFlag, dropped, marks };
}

const row = (label, c) => `  ${label}: ${STATES.map((s) => `${c[s]} ${s}`).join(", ")}`;

/** The printed section (local only). */
export function renderAgentLessons(root, opts = {}) {
  const k = agentLessonCounts(root, opts);
  const marked = Object.entries(k.marks).sort((a, b) => a[0].localeCompare(b[0]));
  const dropped = Object.entries(k.dropped).sort((a, b) => a[0].localeCompare(b[0]));
  return [
    "AGENT LESSONS — local files only; nothing here is sent.",
    "per role",
    ...Object.entries(k.byRole)
      .sort()
      .map(([r, c]) => row(r, c)),
    "per proof class",
    ...Object.entries(k.byProof).map(([p, c]) => row(p, c)),
    "per flag",
    ...Object.entries(k.byFlag)
      .sort()
      .map(([f, c]) => row(f, c)),
    "dropped at staging",
    ...(dropped.length ? dropped.map(([r, n]) => `  ${r}: ${n}`) : ["  none"]),
    "marks per record",
    ...marked.map(([id, m]) => `  ${id}: ${MARK_KINDS.map((x) => `${m[x]} ${x}`).join(", ")}`),
  ].join("\n");
}
