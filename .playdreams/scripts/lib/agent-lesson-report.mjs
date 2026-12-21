// THE LOCAL COUNTS for agent lessons (step 2.6) — LOCAL FILES ONLY: it reads no telemetry and sends
// nothing. Counts applied / sent / withheld / local-only / rolled-back per role, per proof class
// (proven vs unproven) and per flag; lines dropped at staging per reason; and used / wrong /
// confirms / moved marks per record; and the return path's shared state per candidate and rejection
// category (Wave R4, written at each update and apply). Nobody in the project decides a lesson, so there is no
// acceptance rate here: the owner's own review measures that (harness-dev kb-review stats).
//
// Sources: agent-lesson candidates (status and kb.sendable), exported.jsonl `via: "sync"` (sent),
// withheld.jsonl, the staging drop counts (lesson-stage-stats.json) and marks.jsonl.
import nodeFs from "node:fs";
import { join } from "node:path";
import { KNOWLEDGE_EXPORTED } from "../field-knowledge.mjs";
import { STAGE_STATS } from "./agent-lesson-stage.mjs";
import { AGENT_KIND, agentCandidates, MARKS, readLines, WITHHELD } from "./agent-lesson-store.mjs";

const STATES = ["applied", "sent", "withheld", "local-only", "rolled-back"];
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
  const sent = new Set(
    read(KNOWLEDGE_EXPORTED)
      .filter((l) => l.via === "sync")
      .map((l) => l.fingerprint),
  );
  const withheld = new Set(read(WITHHELD).map((l) => l.fingerprint));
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
  const byShared = {};
  const rejected = {};
  let all = [];
  try {
    all = agentCandidates(root, { fsLike }).filter((c) => c.kind === AGENT_KIND);
  } catch {
    /* no candidates */
  }
  for (const c of all) {
    if (c.status === "rolled-back") {
      bump("rolled-back", c);
      continue;
    }
    if (c.status !== "applied") continue;
    bump("applied", c);
    // the return path (Wave R4): what the owner decided, as of the last update or apply
    const st = c.shared?.state ?? "unmapped";
    byShared[st] = (byShared[st] ?? 0) + 1;
    if (st === "rejected") rejected[c.shared.category] = (rejected[c.shared.category] ?? 0) + 1;
    if (sent.has(c.fingerprint)) bump("sent", c);
    if (withheld.has(c.fingerprint)) bump("withheld", c);
    if (c.kb?.sendable !== true) bump("local-only", c);
  }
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
  return { byRole, byProof, byFlag, dropped, marks, byShared, rejected };
}

const row = (label, c) => `  ${label}: ${STATES.map((s) => `${c[s]} ${s}`).join(", ")}`;

const counted = (o) => {
  const e = Object.entries(o).sort((a, b) => a[0].localeCompare(b[0]));
  return e.length ? e.map(([k, n]) => `  ${k}: ${n}`) : ["  none"];
};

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
    "shared state (as of the last update)",
    ...counted(k.byShared),
    "rejected per category",
    ...counted(k.rejected),
    "dropped at staging",
    ...(dropped.length ? dropped.map(([r, n]) => `  ${r}: ${n}`) : ["  none"]),
    "marks per record",
    ...marked.map(([id, m]) => `  ${id}: ${MARK_KINDS.map((x) => `${m[x]} ${x}`).join(", ")}`),
  ].join("\n");
}
