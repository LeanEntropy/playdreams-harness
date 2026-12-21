// THE HAND-BACK RESULT BLOCK — the typed end of every harness dispatch's return (plan 1.1).
//
//     RESULT:
//     status: done | partial | blocked
//     artifacts: <paths written or changed, comma-separated, or none>
//     evidence: <paths proving it: test output, capture pngPath, verify record — or none>
//     questions: <open questions for the orchestrator, or none>
//
// `RESULT:` is a whole line, upper case; the four keys follow it on consecutive lines (a leading
// `- ` is fine, so is a code fence around the block). The LAST block in the text counts. `done`
// owes evidence; `partial` and `blocked` may say `none`. Pure functions, no I/O: the SubagentStop
// gate (hooks/handback-gate.mjs) and the runtime-neutral CLI (scripts/handback-check.mjs, the Codex
// path) share them, so both runtimes reject exactly the same returns.

export const STATUSES = Object.freeze(["done", "partial", "blocked"]);
export const FIELDS = Object.freeze(["status", "artifacts", "evidence", "questions"]);

export const TEMPLATE = [
  "RESULT:",
  "status: done | partial | blocked",
  "artifacts: <paths written or changed, comma-separated, or none>",
  "evidence: <paths proving it: test output, capture pngPath, verify record, or none>",
  "questions: <open questions for the orchestrator, or none>",
].join("\n");

const HEADER_RE = /^[ \t>]*RESULT:[ \t]*$/;
const FIELD_RE = /^[ \t>]*(?:[-*][ \t]+)?([a-z]+)[ \t]*:[ \t]*(.*)$/;
const FENCE_RE = /^[ \t]*(?:```|~~~)/;
// A value that stands for content instead of being content: a template slot, or a bare filler word.
const SLOT_RE = /<[^<>]*>/;
const FILLER_RE = /^(?:tbd|todo|tba|\.{2,}|…|xxx+|placeholder|fill(?: me)? in|\?+|-+|_+)$/i;
const SHORT_IDLE = 80;

export function isWaiting(text) {
  return (
    typeof text === "string" &&
    text.length <= 200 &&
    /\bwait(?:ing)?\b.*\b(background|job|agent|task)\b/i.test(text) &&
    !parseResultBlock(text)
  );
}

// Use the same field boundaries for validation and measuring the accompanying report.
function readResult(text) {
  if (typeof text !== "string" || !text) return null;
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  let start = -1;
  for (let i = 0; i < lines.length; i++) if (HEADER_RE.test(lines[i])) start = i;
  if (start < 0) return null;
  const block = {};
  let end = start + 1;
  for (; end < lines.length; end++) {
    if (FENCE_RE.test(lines[end])) break;
    const m = FIELD_RE.exec(lines[end]);
    if (!m || !FIELDS.includes(m[1])) break;
    if (!(m[1] in block)) block[m[1]] = m[2].trim();
  }
  return { block, lines, start, end };
}

/** The last RESULT block in `text` as { status, artifacts, evidence, questions } (missing keys absent), or null. */
export function parseResultBlock(text) {
  return readResult(text)?.block ?? null;
}

export function isBlockOnly(text) {
  const result = readResult(text);
  if (!result) return false;
  const { lines, start, end } = result;
  const before = FENCE_RE.test(lines[start - 1]) ? start - 1 : start;
  const after = FENCE_RE.test(lines[end]) ? end + 1 : end;
  return [...lines.slice(0, before), ...lines.slice(after)].join("\n").trim().length < 200;
}

const isFiller = (v) => SLOT_RE.test(v) || FILLER_RE.test(v.trim());

/**
 * Judge one return text. `kind` is ok | empty | idle | missing | placeholder | invalid; `problems`
 * names each thing to fix, in words the fix-it message can repeat.
 */
export function checkHandback(text) {
  const t = typeof text === "string" ? text.trim() : "";
  if (!t) return { ok: false, kind: "empty", problems: ["the return is empty"] };
  const block = parseResultBlock(t);
  if (!block) {
    const idle = t.length < SHORT_IDLE;
    return {
      ok: false,
      kind: idle ? "idle" : "missing",
      problems: [
        idle
          ? `the return is an idle acknowledgement ("${t.slice(0, 60)}") with no report`
          : "the return has no RESULT: block",
      ],
    };
  }
  const problems = [];
  let placeholder = false;
  for (const f of FIELDS) {
    const v = block[f];
    if (v === undefined) problems.push(`'${f}:' is missing`);
    else if (!v) problems.push(`'${f}:' is empty (write none if there is nothing)`);
    else if (isFiller(v)) {
      placeholder = true;
      problems.push(`'${f}:' is still a placeholder ("${v.slice(0, 60)}")`);
    }
  }
  const status = (block.status ?? "").toLowerCase();
  if (block.status && !isFiller(block.status) && !STATUSES.includes(status))
    problems.push(
      `'status:' must be one of ${STATUSES.join(", ")} (got "${block.status.slice(0, 40)}")`,
    );
  if (status === "done" && /^none\.?$/i.test(block.evidence ?? ""))
    problems.push("'status: done' needs evidence: name the test output, capture or verify record");
  if (!problems.length) return { ok: true, kind: "ok", problems, block };
  return { ok: false, kind: placeholder ? "placeholder" : "invalid", problems, block };
}

/** Judge several texts one subagent produced (final message, handback reports): any valid one passes. */
export function checkHandbacks(texts) {
  const results = texts.filter((x) => typeof x === "string" && x.trim()).map(checkHandback);
  if (!results.length) return checkHandback("");
  return results.find((r) => r.ok) ?? results.find((r) => r.block) ?? results[0];
}

/** The fix-it message: what is wrong, then the exact block to end the return with. */
export function fixItMessage(result) {
  return [
    `Hand-back rejected: ${result.problems.join("; ")}.`,
    "Send your FULL report in this final message, with the RESULT block appended at its end.",
    "Report what is done. Fill every line, using none where nothing applies. Status done needs evidence.",
    "",
    TEMPLATE,
  ].join("\n");
}

// --- scope: which dispatches owe the block -----------------------------------------------------
// A harness dispatch declares itself with a whole line outside any fence: `ROLE: <role>` (every
// implementation, review and architecture dispatch, _dev-story-harness-wrapper.md) or
// `HANDBACK: required` (any other dispatch that opts in). Plain subagents (Explore,
// claude-code-guide, an ad-hoc general-purpose search) carry neither and are never checked.
const ROLE_LINE_RE = /^[ \t]*ROLE:[ \t]*([A-Za-z][\w-]*)[ \t]*$/;
const OPT_IN_RE = /^[ \t]*HANDBACK:[ \t]*required[ \t]*$/;

export function owesResultBlock(prompt) {
  if (typeof prompt !== "string" || !prompt) return false;
  let fenced = false;
  for (const raw of prompt.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (FENCE_RE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced && (ROLE_LINE_RE.test(line) || OPT_IN_RE.test(line))) return true;
  }
  return false;
}
