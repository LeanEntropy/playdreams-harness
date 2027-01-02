/**
 * Low-level shell lexing primitives shared by bash-io-targets.mjs. Spelling-level, not a real shell
 * parser (see that module's header for scope + known misses). Handles quotes, backslash-escaped
 * metacharacters, `\`+newline continuations, redirect operators, heredoc bodies, and `` `…` ``/`$(…)`
 * command substitution.
 */

// Join `\`+newline line continuations before any parsing.
export const normalizeContinuations = (s) => String(s).replace(/\\\r?\n/g, "");

// Remove heredoc BODIES so their lines are not parsed as commands; keep the introducer line.
// Returns { stripped, bodies } — bodies are inline content (e.g. a `python <<PY … PY` script).
export function stripHeredocs(src) {
  const lines = String(src ?? "").split(/\n/);
  const kept = [];
  const bodies = [];
  for (let i = 0; i < lines.length; i++) {
    kept.push(lines[i]);
    const delim = findHeredocDelimiter(lines[i]);
    if (!delim) continue;
    const body = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      if (lines[j].replace(/\r$/, "").trim() === delim) break;
      body.push(lines[j]);
    }
    bodies.push(body.join("\n"));
    i = j;
  }
  return { stripped: kept.join("\n"), bodies };
}

function findHeredocDelimiter(line) {
  let quote = null;
  let res = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "<" && line[i + 1] === "<" && line[i + 2] !== "<") {
      let j = i + 2;
      if (line[j] === "-") j++;
      while (j < line.length && /\s/.test(line[j])) j++;
      const q = line[j] === "'" || line[j] === '"' ? line[j++] : null;
      let word = "";
      while (j < line.length && (q ? line[j] !== q : /[A-Za-z0-9_]/.test(line[j])))
        word += line[j++];
      if (word) res = word;
      i = j - 1;
    }
  }
  return res;
}

// Pull `` `…` `` and `$(…)` command-substitution BODIES out for recursive parsing, blanking each to a
// space in the outer text. Quotes are opaque here — a substitution inside a double quote is left to
// block-secret-reads' fail-closed fallback rather than resolved (a documented miss).
export function extractSubs(s) {
  const subs = [];
  let out = "";
  let quote = null;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
      i++;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      i++;
    } else if (ch === "`") {
      const end = s.indexOf("`", i + 1);
      if (end < 0) {
        out += " ";
        i++;
      } else {
        subs.push(s.slice(i + 1, end));
        out += " ";
        i = end + 1;
      }
    } else if (ch === "$" && s[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      while (j < s.length && depth > 0) {
        if (s[j] === "(") depth++;
        else if (s[j] === ")") depth--;
        j++;
      }
      subs.push(s.slice(i + 2, j - 1));
      out += " ";
      i = j;
    } else {
      out += ch;
      i++;
    }
  }
  return { blanked: out, subs };
}

/**
 * PowerShell's `*> file`, `*>> file` and `*>&1` (every stream) as the plain `>`, `>>` and `2>&1`, so
 * that the `*` is not read as "every file". Text in quotes stays. For the PowerShell tool only.
 */
export const psStreams = (s) =>
  String(s).replace(
    /'[^']*'|"(?:`[\s\S]|[^"`])*"|`[\s\S]|(^|[\s;|&({])\*>(>|&1)?/g,
    (all, before, more) =>
      before === undefined ? all : `${before}${more === "&1" ? "2>&1" : `>${more ?? ""}`}`,
  );

// A redirect operator at the START of `rest`. Longest / most-specific first. `dup` (`2>&1`, `>&-`) is
// fully consumed and names no file; `readwrite` (`<>`) both reads and writes; `>&word` is a write.
const REDIRECT_FORMS = [
  { re: /^&>>/, dir: "out" },
  { re: /^&>/, dir: "out" },
  { re: /^<<</, dir: "herestring" },
  { re: /^<<-?/, dir: "heredoc" },
  { re: /^\d*<>/, dir: "readwrite" },
  { re: /^\d*[<>]&\d+-?/, dir: "dup" },
  { re: /^\d*[<>]&-/, dir: "dup" },
  { re: /^\d*>&/, dir: "out" },
  { re: /^\d*>>/, dir: "out" },
  { re: /^\d*>\|?/, dir: "out" },
  { re: /^\d*</, dir: "in" },
];
function matchRedirect(rest) {
  for (const { re, dir } of REDIRECT_FORMS) {
    const m = re.exec(rest);
    if (m) return { dir, len: m[0].length };
  }
  return null;
}

// Backslash-escaped metacharacters become literal (but `\` before a normal char stays literal too,
// so a Windows path `C:\keys\release.jks` is preserved).
const ESCAPABLE = new Set(["<", ">", "&", "|", ";", "(", ")", "`", "$", '"', "'", " ", "\t"]);
// Inside bash double quotes a backslash escapes only these (POSIX); before anything else it is literal.
const DQ_ESCAPABLE = new Set(['"', "\\", "$", "`"]);

// The end (index after the balanced `)`) of a non-empty paren group opening at s[i] that holds no
// blank, quote or separator, else 0. `f()`, `a=(b c)` and `x (cd y)` are not glob groups.
function globGroup(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return j > i + 1 ? j + 1 : 0;
    else if (/[\s;&'"`<>]/.test(c)) return 0;
  }
  return 0;
}

// Quote-aware tokenizer -> a flat list of { t:"word", v, quoted, bare, globs } | { t:"redir", dir } |
// { t:"sep", op } (`op`: the separator character — `;` `&` `|` `(` `)` or a newline; `bare`: the
// word's unquoted text; `globs`: its unquoted paren groups, which only these make a glob).
// Strict callers need the original spelling between separators and must reject incomplete quotes.
// `bash`: the caller KNOWS the dialect is bash, so a backslash escapes a backslash outside quotes and,
// inside double quotes, `"` `\` `$` and backtick (POSIX); `\;` is then a plain escape, not ambiguous.
export function tokenize(s, { strict = false, bash = false } = {}) {
  const out = [];
  const separator = (op, at) => out.push(strict ? { t: "sep", op, at } : { t: "sep", op });
  let cur = "";
  let quoted = false;
  let started = false;
  let bare = "";
  let globs = []; // the word's unquoted paren-group globs, extglob operator included (`@(a|b)`)
  const flush = () => {
    if (cur !== "" || started) out.push({ t: "word", v: cur, quoted, bare, globs });
    cur = "";
    globs = [];
    bare = "";
    quoted = false;
    started = false;
  };
  const n = s.length;
  let i = 0;
  while (i < n) {
    const ch = s[i];
    if (ch === "\\") {
      const esc = s[i + 1] !== undefined && (ESCAPABLE.has(s[i + 1]) || (bash && s[i + 1] === ch));
      // A trailing path separator in PowerShell can look like a Bash escape.
      if (strict && !bash && esc && ";&|".includes(s[i + 1]))
        throw new SyntaxError("Ambiguous shell separator");
      cur += esc ? s[i + 1] : ch;
      i += esc ? 2 : 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      i++;
      started = true;
      quoted = true;
      while (i < n && s[i] !== ch) {
        if (bash && ch === '"' && s[i] === "\\" && DQ_ESCAPABLE.has(s[i + 1])) i++;
        cur += s[i++];
      }
      if (strict && i === n) throw new SyntaxError("Unclosed shell quote");
      i++;
      continue;
    }
    if (ch === " " || ch === "\t") {
      flush();
      i++;
      continue;
    }
    const group = ch === "(" && cur !== "" && !cur.endsWith("=") ? globGroup(s, i) : 0;
    if (group) {
      // A paren group glued to a word (bash extglob `@(a|b)` `!(x)`, a zsh group or glob qualifier
      // `x(.)`) is part of that word, a glob: never a subshell that cuts the word at the `(`.
      globs.push(("@!+*?".includes(cur.at(-1)) ? cur.at(-1) : "") + s.slice(i, group));
      cur += s.slice(i, group);
      bare += s.slice(i, group);
      i = group;
      continue;
    }
    if (ch === "\n" || ch === "\r" || ch === ";" || ch === "(" || ch === ")") {
      flush();
      separator(ch, i);
      i++;
      continue;
    }
    const canRedir =
      ch === "<" || ch === ">" || ch === "&" || (/\d/.test(ch) && cur === "" && !started);
    const r = canRedir ? matchRedirect(s.slice(i, i + 8)) : null;
    if (r) {
      flush();
      out.push({ t: "redir", dir: r.dir });
      i += r.len;
      continue;
    }
    if (ch === "&" || ch === "|") {
      flush();
      separator(ch, i);
      i++;
      continue;
    }
    cur += ch;
    bare += ch;
    i++;
  }
  flush();
  return out;
}
