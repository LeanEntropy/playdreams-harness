// THE SUMMARISER — the only one, and mechanical BY DESIGN, not as a downgrade. It writes the typed
// handoff (goal / state / next / waiting / blockers / where), the user's requests and the
// identifier-bearing tool calls; the anchor index is appended alongside it. It no longer writes the
// assistant's truncated first-lines as "progress" — those read as sentences cut mid-word.
//
// It records no decisions, and it is not supposed to: a PreCompact hook is an unattended subprocess
// with no session in it to reason with, and a script inside Claude Code never needs to call a model
// because Claude Code IS the model. Judgement is the SESSION's job — `/save-context`, or the session
// writing decisions and dead ends into the daily log above the pinned `<!-- precompact:auto -->`
// marker as the work happens. What is recorded there is already the record; compaction leaves it
// alone. See no-model-calls.test.mjs for the guard that keeps a model call out of here.
//
// Split out of precompact-save.mjs so that file stays under the 300-line ceiling and so the
// prose/tool-line split below is testable without running the hook.
import { provenanceLine } from "./summary-provenance.mjs";
import { anchorUnits, withoutWipPaths } from "./transcript-anchors.mjs";
import { isToolLine } from "./transcript-extract.mjs";

// PROSE ONLY. `text` interleaves the assistant's words with the rendered tool calls in the order
// they happened, and most turns OPEN with a tool call — so a first-3-lines slice of the raw text
// reported `Bash(command: cd … && grep -n …)` as the assistant's progress, and the same lines then
// appeared again under "Files & Commands Touched". Identical noise in two of four sections, both
// halves competing for the same 6000-char budget.
//
// The subtraction is EXACT (the message's own rendered tool lines), not a regex guess: TOOL_LINE
// below matches only six argument keys and only capitalised tool names, so it never sees
// `Task(description: …)`, `TodoWrite()` or any `mcp__server__tool(…)` call. It is right for what
// it does (picking IDENTIFIER-bearing lines to keep) and wrong as a filter for what to drop.
export function proseLines(message) {
  return message.text.split("\n").filter((l) => l.trim() && !isToolLine(l, message.toolLines));
}

export function buildSummary(messages) {
  const tasks = messages
    .filter((m) => m.role === "user")
    .map((m) => withoutWipPaths(m.text).slice(0, 300))
    .filter((t) => t.length > 10);
  const work = messages
    .filter((m) => m.role === "assistant")
    .map((m) => withoutWipPaths(proseLines(m).slice(0, 3).join(" ")).slice(0, 200))
    .filter((t) => t.length > 10);
  return { tasks, work, touched: touchedIdentifiers(messages) };
}

// The identifiers a resumed session cannot re-derive: the files edited, the commands run, the
// scripts invoked. They live in the transcript's `tool_use` arguments, which transcript-extract
// renders as `Edit(file_path: ...)` lines — but a prose-only summary truncates those away, which
// is why the notes could say "fixed the hook" and never say which file. This gives them a section.
export const TOOL_LINE =
  /^[A-Z][A-Za-z_]*\((?:file_path|command|pattern|skill|query|notebook_path):/;
export function touchedIdentifiers(messages, max = 12) {
  const seen = new Set();
  const out = [];
  for (let i = messages.length - 1; i >= 0 && out.length < max; i--) {
    if (messages[i].role !== "assistant") continue;
    for (const line of messages[i].text.split("\n")) {
      const l = line.trim().slice(0, 200);
      if (!TOOL_LINE.test(l) || seen.has(l) || withoutWipPaths(line) !== line) continue;
      seen.add(l);
      out.unshift(l);
      if (out.length >= max) break;
    }
  }
  return out;
}

function bullets(items, fallback, max = 10) {
  if (!items.length) return `- ${fallback}\n`;
  return items
    .slice(-max)
    .map((s) => `- ${s.replace(/\n/g, " ").trim()}\n`)
    .join("");
}

// THE HANDOFF SECTION — the typed note's own lines (goal / state / next / waiting / blockers /
// where, scripts/handoff-note.mjs, already capped per field), never a run of truncated assistant
// sentences or a template placeholder. An empty note says so in one line.
export const HANDOFF_SECTION = "## Handoff";
export function formatHandoffSection(lines = []) {
  const body = lines.length
    ? withoutWipPaths(lines.join("\n"))
    : "- (no handoff signal in the transcript)";
  return `${HANDOFF_SECTION}\n\n${body}\n`;
}

/** boundedWrite splitter: the anchor ranking, plus the handoff section PINNED (<= ~700 chars). */
export function memoryUnits(content, opts = {}) {
  const text = String(content);
  const start = text.lastIndexOf(`${HANDOFF_SECTION}\n`); // the auto region's, below any manual one
  const end = start < 0 ? -1 : text.indexOf("\n## ", start + HANDOFF_SECTION.length);
  const stop = end < 0 ? text.length : end;
  return anchorUnits(text, opts).map((u) =>
    start >= 0 && u.offset >= start && u.offset < stop ? { ...u, pinned: true } : u,
  );
}

export function formatDatedLog({ tasks, touched }, prov, TODAY, handoff = []) {
  return (
    `# Session Log ${TODAY}\n\n${provenanceLine({ verb: "Generated", ...prov })}\n\n` +
    `${formatHandoffSection(handoff)}\n` +
    `## Tasks / User Requests\n\n${bullets(tasks, "(no user messages captured)")}\n` +
    `## Files & Commands Touched\n\n${bullets(touched, "(no tool calls captured)", 12)}`
  );
}

export function formatSessionNotes(prov, handoff = []) {
  return `# Session Notes\n\n${provenanceLine(prov)}\n\n${formatHandoffSection(handoff)}`;
}
