// Transcript decoding for the PreCompact hook: a Claude Code `*.jsonl` session transcript in,
// a list of clean `{ role, text }` messages out. Split out of precompact-save.mjs so the parsing
// rules are testable on their own (and so neither file exceeds the 300-line ceiling).
//
// It used to read only the LAST 60 JSONL rows and keep only `text` blocks. Two consequences,
// both measured on a real session:
//   * every exact identifier (file path, script name, commit hash) lived in a `tool_use` block's
//     arguments, so none of them ever reached memory — the notes could say "fixed the hook" but
//     never WHICH file;
//   * the runtime's own wrappers (`<task-notification>`, `<system-reminder>`, `[SYSTEM
//     NOTIFICATION …]`) are plain text inside a user entry, so a killed-agent notification was
//     saved as if it were a project lesson.
// So: decode the WHOLE transcript under an explicit byte budget, keep tool names + their string
// arguments, and strip every runtime wrapper before anything is kept.

import { closeSync, openSync, readSync, statSync } from "node:fs";

// Tail budget for the raw file. Long sessions reach tens of megabytes; the newest entries are the
// ones a resumed context needs, so an oversized transcript is read from the END, not the start.
export const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;

// Budget for the CLEANED result, applied newest-first. Bounds both the LLM prompt and the
// extractive summary regardless of how long the session ran.
export const MAX_EXTRACT_CHARS = 120_000;

// Per-message and per-tool-argument caps: one enormous message must not consume the whole budget.
export const MAX_MESSAGE_CHARS = 2000;
export const MAX_TOOL_ARG_CHARS = 200;

// The TYPED tool arguments kept beside the rendered text, for consumers that index identifiers
// rather than read prose (transcript-anchors.mjs). Rendering truncates hard at
// MAX_TOOL_ARG_CHARS, which is enough for a `file_path` and too short for a `command` — an
// anchor index that only saw the rendered form would systematically miss the tail of every long
// shell line. These are NOT part of the char budget: that budget bounds the LLM prompt and the
// prose summary, both of which read `text` only.
export const MAX_TYPED_ARG_CHARS = 600;

// Tool arguments that carry a FILE BODY rather than an identifier. Their identifiers (the path)
// live in a sibling key, so dropping these keeps the signal and loses only bulk.
const BODY_ARG_KEYS = new Set(["content", "old_string", "new_string", "plan", "prompt", "text"]);

// Runtime-injected wrappers. None of these is anything the user or the assistant said, so none of
// them may reach a memory file. Both closed and unclosed forms: a wrapper truncated by a message
// cap upstream would otherwise leak its opening tag plus everything after it.
//
// `teammate-message` and `local-command-caveat` were added once multi-agent teammate messaging
// landed. Measured over this project's own transcripts, `teammate-message` is the second most
// common injected wrapper after `task-notification`, and its raw `idle_notification` JSON was
// reaching the memory files' "Tasks / User Requests" section as if a human had typed it.
export const WRAPPER_TAGS = [
  "system-reminder",
  "task-notification",
  "teammate-message",
  "command-name",
  "command-message",
  "command-args",
  "local-command-stdout",
  "local-command-stderr",
  "local-command-caveat",
];

// Wrappers carry ATTRIBUTES (`<teammate-message teammate_id="x" color="pink">`). A bare `<tag>`
// pattern matches none of those, so adding a tag to the list above without this would list it and
// still leak every instance. The optional attribute run is the whole fix.
const openTag = (tag) => `<${tag}(?:\\s[^>]*)?>`;

// Untagged runtime text, matched as a substring of a whole line.
export const RUNTIME_LINES = [
  "[SYSTEM NOTIFICATION",
  "Another Claude session sent a message:",
  "This came from another Claude session",
];

/** Remove every runtime wrapper from a text block. Returns the remaining human/agent prose. */
export function stripWrappers(text) {
  let out = String(text ?? "");
  for (const tag of WRAPPER_TAGS) {
    out = out.replace(new RegExp(`${openTag(tag)}[\\s\\S]*?</${tag}>`, "g"), " ");
    // Unclosed: drop from the opening tag to the end rather than keeping the payload.
    out = out.replace(new RegExp(`${openTag(tag)}[\\s\\S]*$`), " ");
    out = out.replace(new RegExp(`</${tag}>`, "g"), " ");
  }
  // The line-oriented forms: runtime text that is not wrapped in a tag at all. `[SYSTEM
  // NOTIFICATION` is one; the other two are the fixed preamble and the fixed safety paragraph the
  // runtime wraps a teammate message in. Stripping the TAG alone leaves those behind, and on a real
  // transcript they were still half of the "Tasks / User Requests" bullets — boilerplate the runtime
  // wrote, saved as if the user had asked for it. Matched as literal prefixes of a whole line.
  out = out
    .split("\n")
    .filter((l) => !RUNTIME_LINES.some((p) => l.includes(p)))
    .join("\n");
  return out.replace(/[ \t]+\n/g, "\n").trim();
}

/** `Read(file_path: .playdreams/hooks/precompact-save.mjs)` — the identifiers, not the payload. */
export function renderToolUse(block) {
  const name = typeof block?.name === "string" ? block.name : "tool";
  const input = block?.input && typeof block.input === "object" ? block.input : {};
  const parts = [];
  for (const [k, v] of Object.entries(input)) {
    if (typeof v !== "string" || !v.trim() || BODY_ARG_KEYS.has(k)) continue;
    const val = stripWrappers(v).replace(/\s+/g, " ").slice(0, MAX_TOOL_ARG_CHARS);
    if (val) parts.push(`${k}: ${val}`);
  }
  return parts.length ? `${name}(${parts.join(", ")})` : `${name}()`;
}

/** `{ name, args }` — the same identifier-bearing arguments renderToolUse prints, untruncated. */
export function toolUseArgs(block) {
  const name = typeof block?.name === "string" ? block.name : "tool";
  const input = block?.input && typeof block.input === "object" ? block.input : {};
  const args = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v !== "string" || !v.trim() || BODY_ARG_KEYS.has(k)) continue;
    const val = stripWrappers(v).replace(/\s+/g, " ").slice(0, MAX_TYPED_ARG_CHARS);
    if (val) args[k] = val;
  }
  return { name, args };
}

/**
 * ONE transcript entry as `{ text, toolLines, tools }`: the clean rendered text (or "" when the
 * entry carries nothing worth keeping), the exact rendered tool lines that text contains, and the
 * typed tool calls it made. `tool_result` bodies are skipped on purpose: they are command output,
 * not intent, and they are where the bulk lives.
 *
 * `toolLines` exists so a prose consumer can subtract the tool renderings EXACTLY rather than
 * guessing at them with a regex: `text` deliberately interleaves prose and tool calls in the
 * order they happened, and a summariser that reads the first N lines of it otherwise reports
 * `Bash(command: …)` as if it were what the assistant concluded.
 */
export function extractEntry(entry) {
  const content = entry?.message?.content;
  const blocks =
    typeof content === "string"
      ? [{ type: "text", text: content }]
      : Array.isArray(content)
        ? content
        : [];
  const parts = [];
  const toolLines = [];
  const tools = [];
  for (const b of blocks) {
    if (b?.type === "text" && typeof b.text === "string") {
      const t = stripWrappers(b.text);
      if (t) parts.push(t);
    } else if (b?.type === "tool_use") {
      const rendered = renderToolUse(b);
      parts.push(rendered);
      toolLines.push(rendered);
      tools.push(toolUseArgs(b));
    }
  }
  return { text: parts.join("\n").slice(0, MAX_MESSAGE_CHARS), toolLines, tools };
}

/**
 * Is `line` one of this message's rendered tool calls? Exact match first; the prefix arm covers
 * the LAST line of a message that MAX_MESSAGE_CHARS truncated mid-render, which would otherwise
 * be the one tool string that still slipped into a prose section.
 */
export function isToolLine(line, toolLines = []) {
  const l = String(line).trim();
  if (!l) return false;
  return toolLines.some((t) => t === l || t.startsWith(l));
}

/** The clean text of ONE transcript entry. Kept as its own name: every caller already uses it. */
export function extractEntryText(entry) {
  return extractEntry(entry).text;
}

/**
 * Which entries count as conversation. Everything else in the file — `attachment`, `system`,
 * `progress`, `summary`, `file-history-snapshot`, `mode`, `ai-title`, … — is runtime bookkeeping.
 * `isMeta` marks a runtime-authored user entry (a slash-command expansion), and `isSidechain`
 * marks a SUBAGENT's own conversation, which is a different thread than the one being compacted.
 */
export function isConversationEntry(entry) {
  if (!entry || (entry.type !== "user" && entry.type !== "assistant")) return false;
  if (entry.isMeta === true || entry.isSidechain === true) return false;
  return Boolean(entry.message);
}

/** Read the tail of a file as UTF-8, capped at `maxBytes`. Whole file when it fits. */
function readTail(path, maxBytes) {
  const size = statSync(path).size;
  const fd = openSync(path, "r");
  try {
    const start = size > maxBytes ? size - maxBytes : 0;
    const buf = Buffer.allocUnsafe(size - start);
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, start + read);
      if (n <= 0) break;
      read += n;
    }
    const text = buf.subarray(0, read).toString("utf-8");
    // A tail read can land mid-line; that partial first line is not valid JSON anyway.
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

/**
 * Decode a transcript into clean `{ role, text }` messages, oldest-first, bounded by
 * `MAX_EXTRACT_CHARS` measured from the NEWEST end. Consecutive assistant duplicates (the
 * streaming transcript records the same message more than once) are collapsed.
 */
export function readTranscriptMessages(
  path,
  { maxChars = MAX_EXTRACT_CHARS, maxBytes = MAX_TRANSCRIPT_BYTES } = {},
) {
  const messages = [];
  for (const line of readTail(path, maxBytes).split("\n")) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a truncated or partial row is not evidence of anything
    }
    if (!isConversationEntry(entry)) continue;
    const { text, toolLines, tools } = extractEntry(entry);
    if (!text) continue;
    messages.push({ role: entry.type === "user" ? "user" : "assistant", text, toolLines, tools });
  }

  // Collapse assistant repeats, newest-first, then apply the character budget from the same end.
  const seen = new Set();
  const kept = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant") {
      const key = m.text.slice(0, 120);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    if (used + m.text.length > maxChars && kept.length) break;
    used += m.text.length;
    kept.unshift(m);
  }
  return kept;
}
