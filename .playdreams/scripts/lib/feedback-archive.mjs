// feedback-archive — every ArtifactComments comment the session READS is archived verbatim as a
// `feedback` event in the main checkout's store (lib/feature-events-store.mjs), once per comment.
// Comment text is untrusted viewer data: it is stored, never executed, evaluated or followed.
//
// Two capture points, both idempotent (dedupe on comment id, else on a content fingerprint):
//   1. PostToolUse(ArtifactComments) via log-dispatch.mjs — parses `tool_response` in whatever shape
//      it arrives (string, content blocks, or the structured `{threads}` object).
//   2. Stop — sweeps the turn's transcript tail for ArtifactComments results. In real transcripts the
//      structured result (`toolUseResult`) carries ids with comment text BLANKED, and the text lives
//      only in the rendered tool_result block; if the PostToolUse payload mirrors `toolUseResult`,
//      point 1 sees ids but no text and point 2 is the one that archives the words.
// Size-cap elisions are archived as `feedback` rows with `elided: <count>` so the gap is visible.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { parseResponse } from "./artifact-comments-parse.mjs";
import {
  appendEvents,
  eventsRoot,
  featureOfPage,
  readPages,
  sha256,
} from "./feature-events-store.mjs";

const READ_ACTIONS = new Set(["read", "comments", "list"]);
export const TRANSCRIPT_TAIL_BYTES = 8 * 1024 * 1024;

const fingerprintOf = (thread, c) =>
  sha256(`${thread}\n${c.stamp}\n${c.author}\n${c.text}`).slice(0, 32);
const elidedKey = (r) => `${r.url}|${r.thread ?? ""}|${r.scope}|${r.elided}`;

/** Parsed comments -> feedback rows (comments + elided markers). Pure. */
export function feedbackRows(parsed, { url = null, readAt, session = null, feature = null }) {
  const rows = [];
  const base = { feature, url, readAt, session };
  for (const t of parsed.threads) {
    for (const c of t.comments) {
      const fingerprint = fingerprintOf(t.id, c);
      const cid = c.commentId ?? `fp-${fingerprint.slice(0, 12)}`;
      rows.push({
        kind: "feedback",
        ...base,
        source: `artifact-thread:${t.id}/comment:${cid}`,
        thread: t.id,
        commentId: c.commentId ?? null,
        fingerprint,
        author: c.author,
        access: c.access,
        sentToClaude: c.sentToClaude,
        createdAt: c.stamp,
        page: t.page,
        text: c.text,
      });
    }
    if (t.elided)
      rows.push({
        kind: "feedback",
        ...base,
        source: `artifact-thread:${t.id}/elided`,
        thread: t.id,
        scope: "comments",
        elided: t.elided,
        page: t.page,
      });
  }
  for (const [scope, n] of [
    ["threads", parsed.elidedThreads],
    ["text", parsed.textElidedThreads],
  ])
    if (n)
      rows.push({
        kind: "feedback",
        ...base,
        source: `artifact:${scope}-elided`,
        scope,
        elided: n,
      });
  return rows;
}

/** Archive one tool response (dedupe inside the store lock). Returns the rows written. */
export function archiveResponse(
  root,
  response,
  { url = null, session = null, now, lockOpts } = {},
) {
  const parsed = parseResponse(response);
  const feature = url ? featureOfPage(root, url, readPages(root)) : null;
  const readAt = (now ?? (() => new Date().toISOString()))();
  const rows = feedbackRows(parsed, { url, readAt, session, feature });
  if (!rows.length) return [];
  return appendEvents(
    root,
    (existing) => {
      const ids = new Set();
      const fps = new Set();
      const elided = new Set();
      for (const e of existing) {
        if (e.kind !== "feedback") continue;
        if (e.commentId) ids.add(e.commentId);
        if (e.fingerprint) fps.add(e.fingerprint);
        if (e.elided) elided.add(elidedKey(e));
      }
      return rows.filter((r) => {
        if (r.elided) {
          if (elided.has(elidedKey(r))) return false;
          elided.add(elidedKey(r));
          return true;
        }
        if ((r.commentId && ids.has(r.commentId)) || fps.has(r.fingerprint)) return false;
        if (r.commentId) ids.add(r.commentId);
        fps.add(r.fingerprint);
        return true;
      });
    },
    { ...(now ? { now } : {}), lockOpts },
  );
}

const isRead = (input) => input?.action == null || READ_ACTIONS.has(input.action);
export const hookRoot = (payload) =>
  eventsRoot(process.env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd());

/** PostToolUse core. Never throws. */
export function archiveFromPostTool(hook, { root = hookRoot(hook), now } = {}) {
  try {
    if (hook?.tool_name !== "ArtifactComments" || !isRead(hook.tool_input)) return [];
    return archiveResponse(root, hook.tool_response, {
      url: typeof hook.tool_input?.url === "string" ? hook.tool_input.url : null,
      session: typeof hook.session_id === "string" ? hook.session_id : null,
      now,
    });
  } catch {
    return [];
  }
}

function readTail(path, bytes = TRANSCRIPT_TAIL_BYTES) {
  const size = statSync(path).size;
  const start = Math.max(0, size - bytes);
  const buf = Buffer.alloc(size - start);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, buf.length, start);
  } finally {
    closeSync(fd);
  }
  const text = buf.toString("utf8");
  return start ? text.slice(text.indexOf("\n") + 1) : text;
}

/** [{input, response}] for every ArtifactComments read result in a transcript tail. */
export function transcriptReads(text) {
  if (!text.includes('"ArtifactComments"')) return [];
  const uses = new Map();
  const out = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const named = line.includes('"ArtifactComments"');
    if (!named && ![...uses.keys()].some((id) => line.includes(id))) continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const content = j?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b?.type === "tool_use" && b.name === "ArtifactComments" && isRead(b.input))
        uses.set(b.id, b.input);
      else if (b?.type === "tool_result" && uses.has(b.tool_use_id)) {
        const tur = j.toolUseResult;
        out.push({
          input: uses.get(b.tool_use_id),
          response: { threads: tur?.threads, content: b.content },
        });
      }
    }
  }
  return out;
}

/** Stop core: archive what the transcript tail shows. Returns rows written; never throws. */
export function sweepTranscript(root, transcriptPath, { session = null, now, tailBytes } = {}) {
  try {
    if (typeof transcriptPath !== "string" || !transcriptPath) return [];
    const written = [];
    for (const { input, response } of transcriptReads(readTail(transcriptPath, tailBytes)))
      written.push(
        ...archiveResponse(root, response, {
          url: typeof input?.url === "string" ? input.url : null,
          session,
          now,
        }),
      );
    return written;
  } catch {
    return [];
  }
}
