// THE PER-PERSONA SILENCE COUNTER — one SessionStart lesson-banner line (lesson-events.mjs
// lessonBanner, no new process). Over the last 7 days: the persona dispatch rows in model-runs.jsonl
// (`dispatch:<persona>`, written by log-dispatch.mjs) against that persona's agent lessons
// (staged, applied or withheld — any agent candidate it owns). A persona that ran and taught nothing
// is named; otherwise nothing prints. Only the run log's tail is read. Never throws.
import nodeFs from "node:fs";
import { join } from "node:path";
import { readCandidates } from "../lesson-events.mjs";
import { RUN_LOG } from "../paths.mjs";
import { personaIds } from "./roles.mjs";
import { displayNames, idAlternation } from "./roles-derive.mjs";

export const WINDOW_MS = 7 * 24 * 3600_000;
const TAIL_BYTES = 1024 * 1024;
const PERSONAS = displayNames(personaIds());
const DISPATCH_RE = new RegExp(`^dispatch:(${idAlternation(personaIds())})$`, "i");
const AGENT_KINDS = ["agent-lesson", "agent-finding"];

function tailRows(path, fsLike) {
  try {
    const size = fsLike.statSync(path).size;
    const len = Math.min(size, TAIL_BYTES);
    const fd = fsLike.openSync(path, "r");
    const buf = Buffer.alloc(len);
    try {
      fsLike.readSync(fd, buf, 0, len, size - len);
    } finally {
      fsLike.closeSync(fd);
    }
    const lines = buf.toString("utf8").split("\n");
    if (len < size) lines.shift();
    const out = [];
    for (const l of lines)
      try {
        if (l.trim()) out.push(JSON.parse(l));
      } catch {
        /* a torn line */
      }
    return out;
  } catch {
    return [];
  }
}

/** The banner lines: one per persona with dispatches and 0 lessons in the window. */
export function silenceLines(root, { nowMs = Date.now(), fsLike = nodeFs, candidates } = {}) {
  try {
    const inWindow = (iso) => nowMs - Date.parse(iso ?? "") <= WINDOW_MS;
    const ran = {};
    for (const r of tailRows(join(root, RUN_LOG), fsLike)) {
      // One row per dispatch: an attempt's start and claim rows (lib/attempts.mjs) are not runs.
      if (r?.phase === "start" || r?.phase === "stop") continue;
      const p = DISPATCH_RE.exec(String(r?.role ?? ""))?.[1]?.toLowerCase();
      if (p && inWindow(r.ts)) ran[p] = (ran[p] ?? 0) + 1;
    }
    if (!Object.keys(ran).length) return [];
    const taught = new Set(
      (candidates ?? readCandidates(root, { fsLike }))
        .filter((c) => AGENT_KINDS.includes(c.kind) && inWindow(c.proposedAt))
        .map((c) => c.role),
    );
    return Object.entries(ran)
      .filter(([p]) => !taught.has(p))
      .map(
        ([p, n]) =>
          `[lessons] ${PERSONAS[p]}: ${n} dispatch${n === 1 ? "" : "es"}, 0 lessons in 7 days — its dispatches end with no \`lesson:\` line (or every line was refused; see the refusal count)`,
      );
  } catch {
    return [];
  }
}
