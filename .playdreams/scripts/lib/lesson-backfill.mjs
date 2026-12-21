// TRANSCRIPT BACKFILL — `lesson-propose.mjs stage --transcripts --since <YYYY-MM-DD> [--dry-run]`.
// Replays the subagent messages in this project's Claude Code transcripts
// (`~/.claude/projects/<project dir>/<session>/subagents/agent-<id>.jsonl`, worktree dirs of the
// project included) through stageLessons: the same automatic, no-question path SubagentStop takes.
// Every assistant message carrying a marker is replayed (a resumed agent or a teammate has more than
// one final message); staging dedupes lessons on their claim key and marks per edge, so a second run
// stages nothing. The session id is the transcript's own directory name, so `ev=` proof binds only to
// work that session recorded in the ledger — nothing is backdated or invented. Transcript text is
// DATA: it is parsed for the typed lines only. `--since` filters each RECORD by its own timestamp
// (an undated record is never admitted), and the candidate keeps that original observation time as
// `observedAt`, apart from its ingest time `proposedAt`. `--dry-run` parses and counts, writing nothing.
import nodeFs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { matchProjectDirs } from "../../hooks/transcript-locate.mjs";
import { claimKey, MARKER_RE, parseAgentLines } from "./agent-lesson-line.mjs";
import { agentCandidates } from "./agent-lesson-store.mjs";

const AGENT_FILE_RE = /^agent-([A-Za-z0-9_-]{1,128})\.jsonl$/;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const DEFAULT_PROJECTS_DIR = () => join(homedir(), ".claude", "projects");

const ls = (p, fsLike) => {
  try {
    return fsLike.readdirSync(p);
  } catch {
    return [];
  }
};

/** The project's transcript dirs: its own, plus its worktrees' (`<dir>--claude-worktrees-…`). */
export function projectDirs(root, projectsDir, fsLike = nodeFs) {
  const entries = ls(projectsDir, fsLike);
  const own = matchProjectDirs(entries, root);
  const worktrees = entries.filter((e) =>
    own.some((d) => e.startsWith(`${d}--claude-worktrees-`) || e.startsWith(`${d}--worktrees-`)),
  );
  return [...new Set([...own, ...worktrees])].map((d) => join(projectsDir, d));
}

/** The marked texts of ONE transcript record (assistant text blocks, SubagentHandback reports). */
function markedTexts(rec) {
  const c = rec?.type === "assistant" ? rec.message?.content : null;
  if (c == null) return [];
  const parts = Array.isArray(c) ? c : [{ type: "text", text: c }];
  const out = [];
  const text = parts
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
  if (text && MARKER_RE.test(text)) out.push(text);
  // A SubagentHandback report (Claude Code >= 2.1.271) is a tool_use input, not a text block.
  for (const p of parts)
    if (
      p?.type === "tool_use" &&
      p.name === "SubagentHandback" &&
      typeof p.input?.message === "string" &&
      MARKER_RE.test(p.input.message)
    )
      out.push(p.input.message);
  return out;
}

/**
 * Every marked record in a transcript whose OWN timestamp is at or after `sinceMs`, yielded one at a
 * time as `{ text, observedAt }`. The file is STREAMED line by line and nothing is held beyond the
 * current record; a record with no valid timestamp is never admitted (counted in `stats.undated`).
 */
export async function* markedRecords(path, { sinceMs = 0, stats = {}, fsLike = nodeFs } = {}) {
  let input;
  try {
    input = fsLike.createReadStream(path, { encoding: "utf8" });
  } catch {
    return;
  }
  const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  try {
    for await (const l of lines) {
      if (!l.includes('"assistant"')) continue;
      let rec;
      try {
        rec = JSON.parse(l);
      } catch {
        continue;
      }
      const texts = markedTexts(rec);
      if (!texts.length) continue;
      const ts = Date.parse(rec.timestamp ?? "");
      if (!Number.isFinite(ts)) {
        stats.undated = (stats.undated ?? 0) + texts.length;
        continue;
      }
      if (ts < sinceMs) continue;
      for (const text of texts) yield { text, observedAt: new Date(ts).toISOString() };
    }
  } catch {
    /* an unreadable transcript yields what was read */
  } finally {
    lines.close();
    input.destroy?.();
  }
}

/**
 * Every marked subagent record since `sinceMs`, across the project's transcripts, as ONE async
 * iterator of `{ file, session, agentId, subagentType, edge, text, observedAt }` — read lazily, one
 * transcript at a time. The file's mtime decides nothing: a restored or clock-skewed transcript can
 * carry new records under an old mtime, so every file is read and filtered by record.
 */
export async function* subagentRecords(
  root,
  { sinceMs, projectsDir = DEFAULT_PROJECTS_DIR(), fsLike = nodeFs, stats = {} },
) {
  for (const dir of projectDirs(root, projectsDir, fsLike))
    for (const session of ls(dir, fsLike)) {
      if (!ID_RE.test(session)) continue;
      const sub = join(dir, session, "subagents");
      for (const f of ls(sub, fsLike)) {
        const m = AGENT_FILE_RE.exec(f);
        if (!m) continue;
        let who = null; // the sidecar is read once, and only for a file with a marked record
        for await (const r of markedRecords(join(sub, f), { sinceMs, stats, fsLike })) {
          if (!who) {
            let meta = {};
            try {
              meta = JSON.parse(fsLike.readFileSync(join(sub, `agent-${m[1]}.meta.json`), "utf8"));
            } catch {
              /* no sidecar: attribute by the line alone */
            }
            const id = ID_RE.test(String(meta.toolUseId ?? "")) ? meta.toolUseId : m[1];
            who = {
              file: join(sub, f),
              session,
              agentId: m[1],
              subagentType: meta.customAgentType ?? meta.spawnedAgentType ?? meta.agentType ?? "",
              edge: `dispatch:${id}`,
            };
          }
          yield { ...who, ...r };
        }
      }
    }
}

/**
 * Replay (or, with `dryRun`, count) the subagent lessons since `since` (YYYY-MM-DD), staging each
 * record as it is read. `{ agents, messages, staged, upgraded, marks, refused, undated, wouldStage }`.
 * `stage` is injectable (tests); it defaults to agent-lesson-stage.mjs stageLessons.
 */
export async function backfill(
  root,
  { since, dryRun = false, projectsDir = DEFAULT_PROJECTS_DIR(), fsLike = nodeFs, stage, ...opts },
) {
  const sinceMs = Date.parse(`${since}T00:00:00.000Z`);
  const stats = {};
  const files = new Set();
  const r = { agents: 0, messages: 0, staged: 0, upgraded: 0, marks: 0, refused: 0 };
  const have = dryRun
    ? new Set(agentCandidates(root, { fsLike }).map((c) => claimKey(c.lesson)))
    : null;
  if (dryRun) r.wouldStage = 0;
  const stageFn = dryRun
    ? null
    : (stage ?? (await import("./agent-lesson-stage.mjs")).stageLessons);
  for await (const rec of subagentRecords(root, { sinceMs, projectsDir, fsLike, stats })) {
    files.add(rec.file);
    r.messages++;
    if (dryRun) {
      const { lessons, refused } = parseAgentLines(rec.text);
      r.refused += refused.length;
      for (const l of lessons) {
        const k = claimKey(l.claim);
        if (have.has(k)) continue;
        have.add(k);
        r.wouldStage++;
      }
      continue;
    }
    const s = await stageFn({
      root,
      source: "dispatch",
      subagentType: rec.subagentType,
      text: rec.text,
      edge: rec.edge,
      session: rec.session,
      observedAt: rec.observedAt, // when the agent wrote it; proposedAt stays the ingest time
      fsLike,
      ...opts,
    });
    r.staged += s.staged.length;
    r.upgraded += s.upgraded.length;
    r.marks += s.marks;
    r.refused += s.refused?.length ?? 0;
  }
  r.agents = files.size;
  r.undated = stats.undated ?? 0;
  return r;
}
