// A small shell scanner for codex-exec-guard.mjs: a command string in one of three dialects
// (bash, ps = PowerShell, cmd) -> every simple command it would EXECUTE, in order. Zero deps, no
// spawn, no filesystem: it runs on every Bash/PowerShell tool call.
// What it understands, because each one decides whether text is execution or data:
//   quotes      bash '…' literal, "…" with \ escapes; ps '…' ('' escape), "…" (` escape); cmd "…"
//   comments    # at a word start (bash, ps), <# … #> (ps), :: at a command start (cmd)
//   heredocs    bash <<DELIM / <<-DELIM / <<'DELIM' — the body is the command's stdin, never a
//               command; an UNQUOTED delimiter still expands $(…) and `…` in the body, as bash does
//   substitution $(…) <(…) >(…) and `…` (bash, also inside "…"); ps $(…) @(…) (…) {…} and $(…)
//               inside "…" and @"…"@ — each nested script's commands are reported as commands
//   separators  ; | || && newline, bash &, cmd &; redirections drop their target word
// A word carries `group` (a ps (…)/@(…)/{…}'s commands) and `comma` (a ps array element follows).
// Not a full shell: no alias or parameter expansion (the guard resolves same-command variables).
import { closingTick, dquote, expandInto, readHeredocs } from "./codex-exec-quote.mjs";
import { MAX_DEPTH } from "./codex-exec-words.mjs";
export const BASH = "bash";
export const PS = "ps";
export const CMD = "cmd";
export const SUBST = "\u0001"; // stands in for a substitution inside a word's text
/**
 * Every simple command `src` would execute: [{ words: [{text, quoted, bare, group?, comma?, subst?}],
 * heredoc, pipedFrom }]. `bare` holds only the word's UNQUOTED, unescaped characters (glob checks).
 */
export function scan(src, dialect = BASH) {
  const out = [];
  parse(String(src ?? ""), 0, dialect, null, out);
  return out;
}

const isSpace = (c) => c === " " || c === "\t";
const opener = { "(": ")", "{": "}" };
export const SCAN_CAP = MAX_DEPTH * 50;
let level = 0;
/**
 * The scanner proper. Parses from `i` until `stop` (or the end); returns the index after it. Each
 * nested span re-enters it: past SCAN_CAP levels the rest is ONE unreadable word, judged as text.
 */
export function parse(s, i, d, stop, out) {
  if (level >= SCAN_CAP) {
    out.push({ words: [{ text: s.slice(i), quoted: false, bare: "", unreadable: true }] });
    return s.length;
  }
  level++;
  try {
    return parseSpan(s, i, d, stop, out);
  } finally {
    level--;
  }
}
function parseSpan(s, i, d, stop, out) {
  let cmd = { words: [], heredoc: null, pipedFrom: null };
  let cur = null;
  let quoted = false;
  let bare = "";
  let group = null;
  let subst = null;
  let skipNext = false;
  let hereStr = false;
  const pending = [];
  const endWord = (comma = false) => {
    if (cur !== null) {
      const w = {
        text: cur,
        quoted,
        bare,
        ...(group ? { group } : {}),
        ...(subst ? { subst } : {}),
      };
      if (comma) w.comma = true;
      if (hereStr) cmd.heredoc = `${cmd.heredoc ?? ""}${cur}\n`;
      else if (!skipNext) cmd.words.push(w);
      skipNext = false;
      hereStr = false;
    }
    cur = null;
    quoted = false;
    bare = "";
    group = null;
    subst = null;
  };
  const endCmd = (pipe = false) => {
    endWord();
    const done = cmd.words.length || cmd.heredoc ? cmd : null;
    if (done) out.push(done);
    cmd = { words: [], heredoc: null, pipedFrom: pipe ? done : null };
    skipNext = false;
  };
  const nested = (from, close) => {
    const inner = [];
    const j = parse(s, from, d, close, inner);
    out.push(...inner);
    return [inner, j];
  };
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (stop && ch === stop) {
      endCmd();
      return i + 1;
    }
    if (ch === "\n" || ch === "\r") {
      endCmd();
      i++;
      if (pending.length) i = readHeredocs(s, i, pending);
      continue;
    }
    if (isSpace(ch)) {
      endWord();
      i++;
      continue;
    }
    if (cur === null && d !== CMD && ch === "#") {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (d === PS && ch === "<" && next === "#") {
      const j = s.indexOf("#>", i + 2);
      i = j === -1 ? s.length : j + 2;
      continue;
    }
    if (d === CMD && cur === null && !cmd.words.length && s.startsWith("::", i)) {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (ch === "'" && d !== CMD) {
      let j = i + 1;
      let t = "";
      while (j < s.length) {
        if (s[j] === "'" && d === PS && s[j + 1] === "'") {
          t += "'";
          j += 2;
        } else if (s[j] === "'") break;
        else t += s[j++];
      }
      cur = (cur ?? "") + t;
      quoted = true;
      i = j + 1;
      continue;
    }
    if (ch === '"') {
      const [t, j, sub] = dquote(s, i + 1, d, out);
      cur = (cur ?? "") + t;
      quoted = true;
      if (sub) subst = sub;
      i = j;
      continue;
    }
    if (d === PS && cur === null && ch === "@" && (next === '"' || next === "'")) {
      const term = `\n${next}@`;
      const start = s.indexOf("\n", i) + 1 || s.length;
      const end = s.indexOf(term, start);
      const body = s.slice(start, end === -1 ? s.length : end);
      if (next === '"') expandInto(body, PS, out);
      cur = body;
      quoted = true;
      i = end === -1 ? s.length : end + term.length;
      continue;
    }
    const esc = d === BASH ? "\\" : d === PS ? "`" : "^";
    if (ch === esc && i + 1 < s.length) {
      if (next === "\n" || next === "\r") i += next === "\r" && s[i + 2] === "\n" ? 3 : 2;
      else {
        cur = (cur ?? "") + next;
        i += 2;
      }
      continue;
    }
    if (d === BASH && (ch === "$" || ch === "<" || ch === ">") && next === "(") {
      const [inner, j] = nested(i + 2, ")");
      cur = (cur ?? "") + SUBST;
      subst = inner;
      i = j;
      continue;
    }
    if (d === BASH && ch === "`") {
      const j = closingTick(s, i + 1);
      const inner = scan(s.slice(i + 1, j), BASH);
      out.push(...inner);
      cur = (cur ?? "") + SUBST;
      subst = inner;
      i = j + 1;
      continue;
    }
    if (d === PS && ch === "$" && next === "{") {
      const j = s.indexOf("}", i);
      cur = (cur ?? "") + s.slice(i, j === -1 ? s.length : j + 1);
      i = j === -1 ? s.length : j + 1;
      continue;
    }
    if (d === PS && (ch === "(" || ch === "{" || ((ch === "$" || ch === "@") && opener[next]))) {
      const o = ch === "(" || ch === "{" ? ch : next;
      const [inner, j] = nested(i + (o === ch ? 1 : 2), opener[o]);
      cur = (cur ?? "") + SUBST;
      group = inner;
      if (ch === "$") subst = inner;
      i = j;
      continue;
    }
    if (d === BASH && ch === "(" && cur === null) {
      i = nested(i + 1, ")")[1];
      continue;
    }
    if (
      d === BASH &&
      (ch === "{" || ch === "}") &&
      cur === null &&
      (i + 1 >= s.length || isSpace(next) || next === ";" || next === "\n")
    ) {
      endCmd();
      i++;
      continue;
    }
    if (ch === ";" || ch === ")" || ch === "}" || (d !== PS && ch === "(")) {
      if (ch === "}" && d !== PS) {
        cur = (cur ?? "") + ch;
        bare += ch;
        i++;
        continue;
      }
      endCmd();
      i++;
      continue;
    }
    if (ch === "|") {
      if (next === "|") {
        endCmd();
        i += 2;
      } else {
        endCmd(true);
        i++;
      }
      continue;
    }
    if (ch === "&") {
      if (next === "&") {
        endCmd();
        i += 2;
      } else if (d === BASH && next === ">") {
        endWord();
        skipNext = true;
        i += s[i + 2] === ">" ? 3 : 2;
      } else if (d === PS) {
        endWord();
        cmd.words.push({ text: "&", quoted: false });
        i++;
      } else {
        endCmd();
        i++;
      }
      continue;
    }
    if (d === PS && ch === ",") {
      endWord(true);
      i++;
      continue;
    }
    if (ch === "<" && d === BASH && s.startsWith("<<<", i)) {
      endWord();
      hereStr = true;
      i += 3;
      continue;
    }
    if (ch === "<" && d === BASH && next === "<") {
      endWord();
      let j = i + 2;
      const strip = s[j] === "-";
      if (strip) j++;
      while (isSpace(s[j])) j++;
      let delim = "";
      let quotedDelim = false;
      while (j < s.length && !/[\s;|&<>()]/.test(s[j])) {
        if (s[j] === "'" || s[j] === '"' || s[j] === "\\") quotedDelim = true;
        else delim += s[j];
        j++;
      }
      pending.push({ delim, strip, owner: cmd, expand: !quotedDelim, out });
      i = j;
      continue;
    }
    if (ch === ">" || ch === "<") {
      if (cur !== null && /^\d+$|^\*$/.test(cur)) cur = null;
      endWord();
      let j = i + 1;
      while (s[j] === ">" || s[j] === "|") j++;
      if (s[j] === "&") {
        j++;
        while (/[\d-]/.test(s[j] ?? "")) j++;
      } else skipNext = true;
      i = j;
      continue;
    }
    cur = (cur ?? "") + ch;
    bare += ch;
    i++;
  }
  endCmd();
  if (pending.length) readHeredocs(s, s.length, pending);
  return s.length;
}
