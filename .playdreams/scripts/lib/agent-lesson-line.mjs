// THE LESSON LINE — the structural marker a writer (a dispatch's return, or the main session's final
// turn text) ends its message with. Code parses it; nothing else is read from the text.
//
//   lesson: [ev=<feature|gate|verify>:<id> for=<word,word>] <one short rule for this project>
//   wrong: <id> <reason>        (a memory entry, a log section or a shared record; `<id>@<rev>` too)
//   used: <fk-id>
//   moved: <L-id>       (a not-general rejection of an older shared lesson)
//
// The tag's words may come in any order; an engine, and the older `<kind> <kb-scope>` and `unproven`,
// are still read. The line carries NO role: attribution is computed (lesson-attribution.mjs). At most
// 3 lessons and, separately, 3 marks are read per message; the scan is capped at 64 KB and control
// characters are stripped. A `lesson:` line that does not parse is refused with a reason (never
// rewritten). Pure, zero-dep apart from the shared enums and ids.
import { MEMORY_ID_RE } from "./agent-memory.mjs";
import { CLAIM_MAX } from "./field-knowledge-nomination.mjs";

export const KINDS = ["rule", "method", "calibration", "pitfall", "benchmark"];
export const KB_SCOPES = ["universal", "family", "genre"];
export const LINE_ENGINES = ["godot", "unity", "web"];
export const EV_PREFIXES = ["feature", "gate", "verify"];
export const MAX_LESSONS = 3;
export const MAX_MARKS = 3;
export const SCAN_CAP = 64 * 1024;

const LEAD = String.raw`^[\s>*+-]*\`?`;
const LESSON_RE = new RegExp(`${LEAD}lesson:\\s*\\[([^\\]]*)\\]\\s*(.*?)\`?\\s*$`, "i");
const USED_RE = new RegExp(`${LEAD}used:\\s*(\\S+?)\`?\\s*$`, "i");
const WRONG_RE = new RegExp(
  `${LEAD}wrong:\\s*([^\\s@:]+)(@\\d+)?:?(?:\\s+ev=(\\S+))?\\s+(?:(?:—|–|--|-)\\s+)?(?!ev=)(.+?)\`?\\s*$`,
  "i",
);
// `lesson:` without a `[…]` tag: refused as `no-tag`, never silently skipped.
const LOOSE_LESSON_RE = new RegExp(`${LEAD}lesson:`, "i");
export const REFUSAL_REASONS = [
  "no-tag",
  "bad-tag",
  "unproven-with-ev",
  "bad-ev",
  "empty-claim",
  "too-long",
  "multi-line",
  "over-limit",
];
const MOVED_RE = new RegExp(`${LEAD}moved:\\s*(\\S+?)\`?\\s*$`, "i");
const ANY_MARKER_RE = /^[\s>*+-]*`?(?:lesson|used|wrong|moved|insight)\s*[:(]/i;
const ID_RE = /^(?:fk|L)-[A-Za-z0-9][A-Za-z0-9-]{0,80}$/;
const LOCAL_ID_RE = /^L-[A-Za-z0-9][A-Za-z0-9-]{0,80}$/;
const EV_RE = new RegExp(`^(?:${EV_PREFIXES.join("|")}):[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$`);
// C0/C1 control characters, stripped per line after the split on newline.
const CONTROL_RE = /\p{Cc}/gu;

const norm = (s) => s.replace(/\s+/g, " ").trim();
/** The claim key: the claim normalized as fingerprintOf does, trailing punctuation removed. */
export const claimKey = (claim) =>
  norm(String(claim ?? ""))
    .toLowerCase()
    .replace(/[\s.!?;:,]+$/, "");

// `unproven` (or `ev=none`, its common spelling) is the explicit "no evidence" marker: the line travels
// exactly as one with no ev=. Beside a real ev= it is a contradiction, refused as unproven-with-ev.
const UNPROVEN_RE = /^(?:unproven|ev=none)$/i;
// A trailing "(unproven)" on the claim is the same marker, written after the tag.
const TRAILING_UNPROVEN_RE = /\s*\(unproven\)\s*$/i;

/** The tag's words -> `{ kind, scope, engine, ev, for }`, or `{ error }` naming the first failure. */
function parseTag(tag) {
  const out = { kind: null, scope: null, engine: null, ev: null, for: [] };
  let unproven = false;
  for (const t of tag.trim().split(/\s+/).filter(Boolean)) {
    const w = t.toLowerCase();
    if (UNPROVEN_RE.test(t)) unproven = true;
    else if (w.startsWith("ev=")) {
      if (out.ev !== null || !EV_RE.test(t.slice(3))) return { error: "bad-ev" };
      out.ev = t.slice(3);
    } else if (w.startsWith("for=")) out.for.push(...w.slice(4).split(",").filter(Boolean));
    else if (KINDS.includes(w)) out.kind = w;
    else if (KB_SCOPES.includes(w)) out.scope = w;
    else if (LINE_ENGINES.includes(w)) out.engine = w;
    else return { error: "bad-tag" };
  }
  return unproven && out.ev ? { error: "unproven-with-ev" } : out;
}

/**
 * Every lesson and mark in one message. `{ lessons: [{kind, scope, engine, ev, for, claim}],
 * marks: [{mark: "used"|"wrong"|"moved", id, rev?, ev?, reason?}], refused: [{reason, line}] }`. A
 * `lesson:` line that does not parse is refused with its reason (REFUSAL_REASONS), never dropped
 * silently; the caller records it without its text. Never throws.
 */
export function parseAgentLines(text) {
  const out = { lessons: [], marks: [], refused: [] };
  const refuse = (reason, line) => out.refused.push({ reason, line: line.trim() });
  if (typeof text !== "string" || !text) return out;
  const lines = text
    .slice(0, SCAN_CAP)
    .split(/\r?\n/)
    .map((l) => l.replace(CONTROL_RE, " "));
  const seen = new Set();
  const seenMarks = new Set();
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lm = LESSON_RE.exec(raw);
    if (!lm && LOOSE_LESSON_RE.test(raw)) {
      refuse("no-tag", raw);
      continue;
    }
    if (lm) {
      const tag = parseTag(lm[1]);
      const marked = TRAILING_UNPROVEN_RE.test(lm[2]);
      const claim = norm(lm[2].replace(TRAILING_UNPROVEN_RE, ""));
      // A continuation line (indented prose right after the lesson) means a multi-line claim.
      const next = lines[i + 1] ?? "";
      const continued = /^\s+\S/.test(next) && !ANY_MARKER_RE.test(next);
      let why = tag.error ?? null;
      if (!why && marked && tag.ev) why = "unproven-with-ev";
      if (!why && !claim) why = "empty-claim";
      if (!why && claim.length > CLAIM_MAX) why = "too-long";
      if (!why && continued) why = "multi-line";
      if (!why && out.lessons.length >= MAX_LESSONS) why = "over-limit";
      if (why) {
        refuse(why, raw);
        continue;
      }
      const key = claimKey(claim);
      if (seen.has(key)) continue;
      seen.add(key);
      out.lessons.push({ ...tag, claim });
      continue;
    }
    if (out.marks.length >= MAX_MARKS) continue;
    const um = USED_RE.exec(raw);
    if (um && ID_RE.test(um[1])) {
      const k = `used:${um[1]}`;
      if (!seenMarks.has(k)) out.marks.push({ mark: "used", id: um[1] });
      seenMarks.add(k);
      continue;
    }
    const mm = MOVED_RE.exec(raw);
    if (mm && LOCAL_ID_RE.test(mm[1])) {
      const k = `moved:${mm[1]}`;
      if (!seenMarks.has(k)) out.marks.push({ mark: "moved", id: mm[1] });
      seenMarks.add(k);
      continue;
    }
    const wm = WRONG_RE.exec(raw);
    if (wm && (ID_RE.test(wm[1]) || MEMORY_ID_RE.test(wm[1])) && norm(wm[4])) {
      const [, id, rev, ev] = wm;
      const k = `wrong:${id}`;
      const more = { ...(rev && { rev: rev.slice(1) }), ...(EV_RE.test(ev ?? "") && { ev }) };
      if (!seenMarks.has(k))
        out.marks.push({ mark: "wrong", id, ...more, reason: norm(wm[4]).slice(0, 200) });
      seenMarks.add(k);
    }
  }
  return out;
}

/** The cheap pre-check both capture points run before importing anything. */
export const MARKER_RE = /^[\s>*+-]*`?(?:lesson|used|wrong|moved):/im;
