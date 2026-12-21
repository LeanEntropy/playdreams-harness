// SubagentStop HAND-BACK GATE (plan 1.1). A harness dispatch must end its return with the typed
// RESULT block (scripts/lib/handback-block.mjs); an empty return, an idle acknowledgement, a
// template left unfilled or a missing block is sent back once with a fix-it message. A separate
// report and block need one combined resend. A short wait for background work is not a completion.
//
// Routed from ownership-grant.mjs, the one SubagentStop entrypoint (no extra process per subagent
// end), and run FIRST there: a blocked stop means the subagent keeps working, so its dispatch
// grant must stay and its insights/lessons are filed at the stop that really ends it.
//
// SCOPE. Only a dispatch whose prompt declares itself (`ROLE: <role>` or `HANDBACK: required`, a
// whole line) owes the block; the prompt is the first non-meta user record of the subagent's own
// transcript (dispatchPromptOf skips leading fork/compaction/progress records).
// Anything unreadable or undeclared passes untouched, so Explore, claude-code-guide and ad-hoc
// subagents never meet this gate.
//
// NO LOOP. A SubagentStop block makes the subagent continue, so the gate blocks at most once per
// stop chain: `stop_hook_active` (set by Claude Code on a stop that follows a hook block) never
// blocks, and an on-disk counter caps blocks per agent at MAX_BLOCKS for runtimes that do not send
// the flag. A return still incomplete after that is let through and FLAGGED: one row in
// tracking/handback-flags.jsonl plus a systemMessage line.
import nodeFs from "node:fs";
import { join } from "node:path";
import { finalMessageOf } from "../scripts/auto-insights.mjs";
import { handbackTexts } from "../scripts/lib/agent-lesson-hooks.mjs";
import { stopEntry } from "../scripts/lib/attempts.mjs";
import {
  checkHandbacks,
  fixItMessage,
  isBlockOnly,
  isWaiting,
  owesResultBlock,
} from "../scripts/lib/handback-block.mjs";
import { STATE_DIR, TRACKING_DIR } from "../scripts/paths.mjs";

export const MAX_BLOCKS = 2;
export const BLOCKS_DIR = `${STATE_DIR}/handback-blocks`;
export const FLAGS_FILE = `${TRACKING_DIR}/handback-flags.jsonl`;
const COUNTER_TTL_MS = 24 * 3600_000;
const TRANSCRIPT_BYTES = 1024 * 1024;
const PROMPT_RECORDS = 32; // real transcripts reach the prompt within the first 7 records
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const agentIdOf = (payload) => String(payload?.agent_id ?? "").replace(/^agent-/, "");

// Read a bounded head for the dispatch prompt or tail for a report preceding the final block.
function* transcriptRecords(tp, fsLike, tail = false) {
  if (typeof tp !== "string" || !tp) return;
  try {
    const size = fsLike.statSync(tp).size;
    const buf = Buffer.alloc(Math.min(size, TRANSCRIPT_BYTES));
    const fd = fsLike.openSync(tp, "r");
    try {
      fsLike.readSync(fd, buf, 0, buf.length, tail ? size - buf.length : 0);
    } finally {
      fsLike.closeSync(fd);
    }
    const lines = buf.toString("utf8").split("\n");
    for (const line of tail ? lines.reverse() : lines.slice(0, PROMPT_RECORDS)) {
      try {
        yield JSON.parse(line);
      } catch {
        // Blank or truncated record.
      }
    }
  } catch {
    // An unreadable transcript supplies no evidence.
  }
}

function messageText(rec) {
  const c = rec.message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
}

/** First non-meta user record, past fork/compaction/progress metadata and tool results. */
export function dispatchPromptOf(payload, fsLike = nodeFs) {
  for (const rec of transcriptRecords(payload?.agent_transcript_path, fsLike)) {
    if (rec?.type === "user" && rec.isMeta !== true) return messageText(rec);
  }
  return "";
}

function hasEarlierReport(tp, final, fsLike) {
  for (const rec of transcriptRecords(tp, fsLike, true)) {
    if (rec?.type !== "assistant" || rec.isMeta === true) continue;
    const text = messageText(rec).trim();
    // The runtime may supply the final text before the transcript contains it.
    if (text.length > 400 && text !== final.trim() && !isBlockOnly(text)) return true;
  }
  return false;
}

function blocksSoFar(root, id, now, fsLike) {
  try {
    const rec = JSON.parse(fsLike.readFileSync(join(root, BLOCKS_DIR, `${id}.json`), "utf8"));
    return now - Date.parse(rec.ts) < COUNTER_TTL_MS ? Number(rec.n) || 0 : 0;
  } catch {
    return 0;
  }
}

function bumpBlocks(root, id, n, now, fsLike) {
  try {
    const dir = join(root, BLOCKS_DIR);
    fsLike.mkdirSync(dir, { recursive: true });
    for (const f of fsLike.readdirSync(dir)) {
      const p = join(dir, f);
      if (now - fsLike.statSync(p).mtimeMs > COUNTER_TTL_MS) fsLike.rmSync(p, { force: true });
    }
    fsLike.writeFileSync(
      join(dir, `${id}.json`),
      `${JSON.stringify({ n, ts: new Date(now).toISOString() })}\n`,
    );
  } catch {
    /* the stop_hook_active flag is the primary guard */
  }
}

function flag(root, payload, result, why, now, fsLike) {
  try {
    fsLike.mkdirSync(join(root, TRACKING_DIR), { recursive: true });
    const row = {
      ts: new Date(now).toISOString(),
      agentId: agentIdOf(payload),
      agentType: payload?.agent_type ?? null,
      kind: result.kind,
      why,
      problems: result.problems,
    };
    fsLike.appendFileSync(join(root, FLAGS_FILE), `${JSON.stringify(row)}\n`);
  } catch {
    /* flagging never fails SubagentStop */
  }
}

/**
 * SubagentStop core. → { action: "skip" | "allow" | "block" | "flag", reason?, result? }.
 * Never throws; every uncertainty resolves to skip.
 */
export function decideHandback(payload, { root, now = Date.now(), fsLike = nodeFs } = {}) {
  try {
    const id = agentIdOf(payload);
    if (!ID_RE.test(id)) return { action: "skip" };
    if (!owesResultBlock(dispatchPromptOf(payload, fsLike))) return { action: "skip" };
    const final = finalMessageOf(payload, fsLike);
    if (isWaiting(final)) {
      // The short "waiting on a background task" exit lets the stop through with no RESULT block:
      // a flag row keeps every such exit visible, so the exception cannot hide a skipped hand-back.
      const result = { kind: "waiting", problems: ["a waiting message with no RESULT block"] };
      flag(root, payload, result, "waiting exit", now, fsLike);
      return { action: "allow", result };
    }
    const tp = payload.agent_transcript_path;
    const checked = checkHandbacks([final, ...handbackTexts(tp, fsLike)]);
    const split = isBlockOnly(final) && hasEarlierReport(tp, final, fsLike);
    const result = split
      ? {
          ...checked,
          ok: false,
          kind: "split",
          problems: ["the parent receives only the final message", ...checked.problems],
        }
      : checked;
    if (result.ok) return { action: "allow", result };
    const n = blocksSoFar(root, id, now, fsLike);
    if (payload?.stop_hook_active === true || n >= (split ? 1 : MAX_BLOCKS)) {
      const why = payload?.stop_hook_active === true ? "stop_hook_active" : "block cap";
      const missing = split ? "the full report" : "a complete RESULT block";
      flag(root, payload, result, why, now, fsLike);
      return {
        action: "flag",
        result,
        reason: `[handback-gate] ${id} handed back without ${missing} (${result.problems.join("; ")}); let through to avoid a loop.`,
      };
    }
    bumpBlocks(root, id, n + 1, now, fsLike);
    return { action: "block", result, reason: fixItMessage(result) };
  } catch {
    return { action: "skip" };
  }
}

/**
 * The attempt's claim row (Phase 2.3, lib/attempts.mjs) at a stop that really ends the subagent:
 * the worker's hand-back status, keyed to the dispatch that spawned it (`attemptId`, its
 * tool_use_id from the runtime's meta sidecar). A CLAIM, never a verdict. A blocked stop records
 * nothing (the subagent keeps working). Never throws.
 */
export async function recordAttemptClaim(payload, decision, attemptId, opts = {}) {
  try {
    if (decision?.action === "block" || decision?.result?.kind === "waiting") return null;
    const block = decision?.result?.block;
    const text = block ? "" : finalMessageOf(payload, opts.fsLike ?? nodeFs);
    const e = stopEntry({ attemptId, agentType: payload?.agent_type, text, block });
    if (!e) return null;
    const append = opts.append ?? (await import("../scripts/run-log.mjs")).appendRun;
    append(e);
    return e;
  } catch {
    return null;
  }
}
