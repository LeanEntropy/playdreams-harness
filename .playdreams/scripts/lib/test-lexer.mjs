// Test-file lexers (plan 8.1 safeguard 3, review fix #4) — PURE. They tell code from comments and
// strings in JavaScript/TypeScript, GDScript and C# (lib/test-lexer-cs.mjs) test files, so the integrity audit reads whole
// assertion expressions and never mistakes a commented-out test or a string for code.
//
// lex(text, lang) -> { code, masked, inStr, error }
//   code    the text with every comment blanked to spaces (newlines kept, so offsets and lines hold)
//   masked  `code` with every string/template/regex BODY blanked too (delimiters kept)
//   inStr   1 per offset inside a string body
//   error   null, or why the file could not be read with confidence (unterminated string/comment).
//           A caller treats an error as unparseable — flagged, never passed.

import { lexCs } from "./test-lexer-cs.mjs";

const KEYWORDS_BEFORE_REGEX = new Set(
  "return typeof case do else in of new delete void throw instanceof yield await".split(" "),
);

function buffers(src) {
  return { code: src.split(""), masked: src.split(""), inStr: new Uint8Array(src.length) };
}
const blank = (arr, i) => {
  if (arr[i] !== "\n" && arr[i] !== "\r") arr[i] = " ";
};
function finish(b, error = null) {
  return { code: b.code.join(""), masked: b.masked.join(""), inStr: b.inStr, error };
}

// Mask a string body [from, to) (delimiters excluded).
function maskBody(b, from, to) {
  for (let k = from; k < to; k++) {
    blank(b.masked, k);
    b.inStr[k] = 1;
  }
}

/** A quoted single-line string starting at i (src[i] is the quote). -> index after it, or -1. */
function quoted(src, b, i, q) {
  let k = i + 1;
  while (k < src.length && src[k] !== q) {
    if (src[k] === "\n") return -1;
    k += src[k] === "\\" ? 2 : 1;
  }
  if (k >= src.length) return -1;
  maskBody(b, i + 1, k);
  return k + 1;
}

// Can a `/` at i start a regex literal? Decided by the previous significant code character.
function regexAllowed(code, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(code[j])) j--;
  if (j < 0) return true;
  const ch = code[j];
  if (/[)\]"'`]/.test(ch)) return false;
  if (/[\w$]/.test(ch)) {
    let s = j;
    while (s > 0 && /[\w$]/.test(code[s - 1])) s--;
    return KEYWORDS_BEFORE_REGEX.has(code.slice(s, j + 1).join(""));
  }
  return true;
}

/** A template body from i (just after the backtick or a closing `}`). -> { end } | { interp } | -1 */
function templateBody(src, b, i) {
  let k = i;
  while (k < src.length) {
    if (src[k] === "\\") {
      k += 2;
      continue;
    }
    if (src[k] === "`") {
      maskBody(b, i, k);
      return { end: k + 1 };
    }
    if (src[k] === "$" && src[k + 1] === "{") {
      maskBody(b, i, k);
      return { interp: k + 2 };
    }
    k++;
  }
  return -1;
}

export function lexJs(src) {
  const b = buffers(src);
  const tmpl = []; // brace depth at each open `${`
  let depth = 0;
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") {
        blank(b.code, i);
        blank(b.masked, i);
        i++;
      }
      continue;
    }
    if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return finish(b, "unterminated block comment");
      for (let k = i; k < end + 2; k++) {
        blank(b.code, k);
        blank(b.masked, k);
      }
      i = end + 2;
      continue;
    }
    if (c === "'" || c === '"') {
      const next = quoted(src, b, i, c);
      if (next < 0) return finish(b, `unterminated string at offset ${i}`);
      i = next;
      continue;
    }
    if (c === "`" || (c === "}" && tmpl.length && tmpl.at(-1) === depth)) {
      if (c === "}") tmpl.pop();
      const r = templateBody(src, b, i + 1);
      if (r === -1) return finish(b, `unterminated template literal at offset ${i}`);
      if (r.interp !== undefined) {
        tmpl.push(depth);
        i = r.interp;
      } else i = r.end;
      continue;
    }
    if (c === "/" && regexAllowed(b.code, i)) {
      let k = i + 1;
      let cls = false;
      while (k < n && (cls || src[k] !== "/")) {
        if (src[k] === "\n") return finish(b, `unterminated regex at offset ${i}`);
        if (src[k] === "\\") k++;
        else if (src[k] === "[") cls = true;
        else if (src[k] === "]") cls = false;
        k++;
      }
      if (k >= n) return finish(b, `unterminated regex at offset ${i}`);
      maskBody(b, i + 1, k);
      i = k + 1;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    i++;
  }
  if (tmpl.length) return finish(b, "unterminated template interpolation");
  return finish(b);
}

export function lexGd(src) {
  const b = buffers(src);
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "#") {
      while (i < n && src[i] !== "\n") {
        blank(b.code, i);
        blank(b.masked, i);
        i++;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = src.startsWith(c.repeat(3), i);
      if (triple) {
        const end = src.indexOf(c.repeat(3), i + 3);
        if (end < 0) return finish(b, `unterminated triple-quoted string at offset ${i}`);
        maskBody(b, i + 3, end);
        i = end + 3;
        continue;
      }
      const next = quoted(src, b, i, c);
      if (next < 0) return finish(b, `unterminated string at offset ${i}`);
      i = next;
      continue;
    }
    i++;
  }
  return finish(b);
}

const LANG_BY_EXT = {
  cs: "cs",
  gd: "gd",
  js: "js",
  mjs: "js",
  cjs: "js",
  jsx: "js",
  ts: "js",
  mts: "js",
  cts: "js",
  tsx: "js",
};

/** "gd" | "js" | "cs" | null (unsupported) for a test file path. */
export function langOf(file) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(file ?? ""));
  return m ? (LANG_BY_EXT[m[1].toLowerCase()] ?? null) : null;
}

export function lex(text, lang) {
  if (lang === "cs") return lexCs(String(text ?? ""));
  return lang === "gd" ? lexGd(String(text ?? "")) : lexJs(String(text ?? ""));
}
