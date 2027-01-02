// Comment- and string-stripping for source-text assertions (idx71).
//
// A "never does X" check that greps the raw source of a script/shader matches the file's OWN
// warning comment or a string literal that names the very pattern it forbids — so the check can
// NEVER pass, or (worse) a bare-filename hit reports success vacuously. The engine already strips
// comments before validating (validation-service.ts stripComments); this makes the same discipline
// reusable and adds string literals, which comments alone miss.
//
// The strippers PRESERVE line count (a comment/string becomes blank, never removed) so a matched
// line number still points at the real source line. They are deliberately simple lexers — enough
// for GDScript and JS/TS source-text assertions, not a full parser.

// GDScript: `#` line comments, `"..."`, `'...'`, and `"""..."""` / `'''...'''` blocks.
export function stripGdStringsAndComments(code) {
  return lexStrip(String(code), { hash: true, slashSlash: false, blockSlash: false, triple: true });
}

// JS/TS: `//` and `/* */` comments, `"..."`, `'...'`, and template `` `...` `` literals.
export function stripJsStringsAndComments(code) {
  return lexStrip(String(code), {
    hash: false,
    slashSlash: true,
    blockSlash: true,
    backtick: true,
  });
}

// One char-by-char pass that walks in/out of strings and comments, blanking their spans.
function lexStrip(code, opts) {
  const out = [];
  let i = 0;
  const n = code.length;
  const push = (ch) => out.push(ch);
  while (i < n) {
    const c = code[i];
    const c2 = code[i + 1];
    // line comment
    if (opts.hash && c === "#") {
      i = blankToNewline(code, i, push);
      continue;
    }
    if (opts.slashSlash && c === "/" && c2 === "/") {
      i = blankToNewline(code, i, push);
      continue;
    }
    // block comment /* ... */
    if (opts.blockSlash && c === "/" && c2 === "*") {
      push(" ");
      push(" ");
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/"))
        push(code[i++] === "\n" ? "\n" : " ");
      if (i < n) {
        push(" ");
        push(" ");
        i += 2;
      }
      continue;
    }
    // triple-quoted string (GDScript docstrings/multiline)
    if (opts.triple && (c === '"' || c === "'") && code[i + 1] === c && code[i + 2] === c) {
      const q = c;
      push(" ");
      push(" ");
      push(" ");
      i += 3;
      while (i < n && !(code[i] === q && code[i + 1] === q && code[i + 2] === q))
        push(code[i++] === "\n" ? "\n" : " ");
      if (i < n) {
        push(" ");
        push(" ");
        push(" ");
        i += 3;
      }
      continue;
    }
    // single/double/backtick string
    if (c === '"' || c === "'" || (opts.backtick && c === "`")) {
      const q = c;
      push(" ");
      i++;
      while (i < n && code[i] !== q) {
        if (code[i] === "\\") {
          push(" ");
          push(code[i + 1] === "\n" ? "\n" : " ");
          i += 2;
          continue;
        }
        push(code[i++] === "\n" ? "\n" : " ");
      }
      if (i < n) {
        push(" ");
        i++;
      }
      continue;
    }
    push(c);
    i++;
  }
  return out.join("");
}

function blankToNewline(code, i, push) {
  while (i < code.length && code[i] !== "\n") {
    push(" ");
    i++;
  }
  return i;
}

// Convert a pattern (string or RegExp) into a global-flagged RegExp for scanning.
function toRegExp(pattern) {
  if (pattern instanceof RegExp)
    return pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`);
  return new RegExp(String(pattern).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
}

// The line number (1-based) of the first match of `re` in `text`, or 0 if none.
function firstMatchLine(text, re) {
  re.lastIndex = 0;
  const m = re.exec(text);
  if (!m) return 0;
  return text.slice(0, m.index).split("\n").length;
}

// The programmatic verdict: is `pattern` absent from `text` once comments + strings are stripped?
// `lang` = "gd" | "js". `positiveControl`, when given, is a raw string that SHOULD match — proving
// the pattern is live before absence is asserted (an absence that a broken pattern would also
// report is vacuous). Returns { absent, lang, matchLine, controlOk }.
export function sourceAbsentVerdict(text, pattern, { lang = "gd", positiveControl } = {}) {
  const re = toRegExp(pattern);
  const stripped =
    lang === "js" ? stripJsStringsAndComments(text) : stripGdStringsAndComments(text);
  const matchLine = firstMatchLine(stripped, re);
  const controlOk =
    positiveControl == null ? null : toRegExp(pattern).test(String(positiveControl));
  return { absent: matchLine === 0, lang, matchLine, controlOk };
}

// The assertion helper a test calls directly. Strips comments + string literals from `text`, then
// throws unless `pattern` is absent. A `positiveControl` (a raw string containing a KNOWN hit) is
// strongly encouraged: without it, a typo in `pattern` makes the "absent" pass meaningless, and the
// helper cannot tell you. When given, a control that does NOT match throws first — the pattern is
// broken, so the absence proves nothing.
export function assertSourceAbsent(text, pattern, { lang = "gd", positiveControl, label } = {}) {
  const v = sourceAbsentVerdict(text, pattern, { lang, positiveControl });
  const what = label ? `${label}: ` : "";
  if (v.controlOk === false)
    throw new Error(
      `${what}positive control did not match /${toRegExp(pattern).source}/ — the pattern is broken, so absence proves nothing`,
    );
  if (!v.absent)
    throw new Error(
      `${what}source-text pattern /${toRegExp(pattern).source}/ found at (stripped) line ${v.matchLine} — expected it to be ABSENT`,
    );
}
