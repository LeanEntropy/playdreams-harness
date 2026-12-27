// C# half of the test lexers (lib/test-lexer.mjs) — PURE. It tells code from comments, strings,
// characters and preprocessor lines, and finds the test methods, skip markers and classes of an NUnit
// file, for the integrity audit (lib/test-integrity.mjs) and for linking a Unity test case to its file
// (lib/unity-test-evidence.mjs).
//
// Strings: "…", @"…", $"…", $@"…", """…""" and $"""…""". An interpolated string is one string,
// holes included. CONSERVATIVE: a string, character or comment that does not close, or an #if (which
// can switch a test off without removing it), is an error, so the file is unreadable, never passed.

/** Index after the character literal at i, or -1. */
function charEnd(src, i) {
  const m = /^'(?:\\[^\r\n][0-9A-Fa-f]{0,8}|[^\\'\r\n]{1,2})'/.exec(src.slice(i, i + 14));
  return m ? i + m[0].length : -1;
}

/** Index after the `}` that closes an interpolation hole whose code starts at i, or -1. */
function holeEnd(src, i) {
  let depth = 0;
  let k = i;
  while (k < src.length) {
    const c = src[k];
    if (c === "/" && (src[k + 1] === "/" || src[k + 1] === "*")) return -1;
    if (c === "'") {
      k = charEnd(src, k);
      if (k < 0) return -1;
      continue;
    }
    const s = stringAt(src, k);
    if (s) {
      if (s.end < 0) return -1;
      k = s.end;
      continue;
    }
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" && depth === 0) return k + 1;
    else if (c === "}" || c === ")" || c === "]") depth--;
    k++;
  }
  return -1;
}

/** The string literal at i -> { body, close, end } (body = [body, close)), { end: -1 } when it does
 * not close, or null when no string starts here. */
function stringAt(src, i) {
  const p = /^[$@]*(?=")/.exec(src.slice(i, i + 12));
  if (!p) return null;
  const interp = p[0].includes("$");
  const verbatim = p[0].includes("@");
  const open = i + p[0].length;
  const bad = { end: -1 };
  let quotes = 0;
  while (src[open + quotes] === '"') quotes++;
  if (quotes >= 3 && !verbatim) {
    const body = open + quotes;
    const close = src.indexOf('"'.repeat(quotes), body);
    if (close < 0 || src[close + quotes] === '"') return bad;
    return { body, close, end: close + quotes };
  }
  const body = open + 1;
  let k = body;
  while (k < src.length) {
    const c = src[k];
    if (c === '"') {
      if (!verbatim || src[k + 1] !== '"') return { body, close: k, end: k + 1 };
      k += 2;
    } else if (c === "\\" && !verbatim) k += 2;
    else if (c === "\n" && !verbatim) return bad;
    else if (interp && c === "{") {
      k = src[k + 1] === "{" ? k + 2 : holeEnd(src, k + 1);
      if (k < 0) return bad;
    } else k++;
  }
  return bad;
}

/** lex() for C#: { code, masked, inStr, error } (see lib/test-lexer.mjs). */
export function lexCs(src) {
  const code = src.split("");
  const masked = src.split("");
  const inStr = new Uint8Array(src.length);
  const blank = (arr, from, to) => {
    for (let k = from; k < to; k++) if (arr[k] !== "\n" && arr[k] !== "\r") arr[k] = " ";
  };
  const done = (error = null) => ({
    code: code.join(""),
    masked: masked.join(""),
    inStr,
    error,
  });
  const drop = (from, to) => {
    blank(code, from, to);
    blank(masked, from, to);
  };
  const lineEnd = (i) => {
    const e = src.indexOf("\n", i);
    return e < 0 ? src.length : e;
  };
  let lineStart = true; // only whitespace so far on this line
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\n") lineStart = true;
    if (/\s/.test(c) || c === "\uFEFF") {
      i++;
      continue;
    }
    if (c === "#" && lineStart) {
      const end = lineEnd(i);
      if (/^#\s*(?:if|elif|else)\b/.test(src.slice(i, end)))
        return done(
          "conditional compilation (#if) can switch a test off; use an assembly definition instead",
        );
      drop(i, end);
      i = end;
      continue;
    }
    lineStart = false;
    if (c === "/" && src[i + 1] === "/") {
      const end = lineEnd(i);
      drop(i, end);
      i = end;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return done("unterminated block comment");
      drop(i, end + 2);
      i = end + 2;
      continue;
    }
    const lit = c === "'" ? { body: i + 1, end: charEnd(src, i) } : stringAt(src, i);
    if (lit) {
      if (lit.end < 0)
        return done(`unterminated ${c === "'" ? "character" : "string"} at offset ${i}`);
      const close = lit.close ?? lit.end - 1;
      blank(masked, lit.body, close);
      inStr.fill(1, lit.body, close);
      i = lit.end;
      continue;
    }
    i++;
  }
  return done();
}

const ID = "[\\p{L}_][\\p{L}\\p{N}_]*";
const TEST_ATTRS = new Set(["Test", "UnityTest", "TestCase", "TestCaseSource", "Theory"]);
const SKIP_ATTRS = new Set([
  "Ignore",
  "Explicit",
  "Platform",
  "UnityPlatform",
  "ConditionalIgnore",
]);
const SKIP_ARG_RE = /\b(?:Ignore|IgnoreReason|Explicit)\s*=(?!=)/;
// Assert.Pass ends a test early as passed; Assume makes it inconclusive; ignoreFailingMessages lets
// logged errors through.
const SKIP_CODE_RE =
  /\bAssert\s*\.\s*(?:Ignore|Inconclusive|Pass)\s*\(|\bAssume\s*\.\s*That\s*\(|\bignoreFailingMessages\s*=(?!\s*(?:=|false\b))/g;

export const ASSERT_START_CS =
  /\b(?:Assert|ClassicAssert|StringAssert|CollectionAssert|FileAssert|DirectoryAssert|LogAssert)\s*\.\s*(?!(?:Ignore|Inconclusive|Pass)\b)\w+\s*(?:<[^()]*?>\s*)?\(/g;

const CLOSES = { "[": "]", "(": ")", "{": "}" };

/** Index of the bracket that closes the one at `open` in masked text, or -1. */
function closeOf(masked, open) {
  const stack = [];
  for (let k = open; k < masked.length; k++) {
    const c = masked[k];
    if (CLOSES[c]) stack.push(CLOSES[c]);
    else if (c === "]" || c === ")" || c === "}") {
      if (stack.pop() !== c) return -1;
      if (!stack.length) return k;
    }
  }
  return -1;
}

// The attributes of one [...] section -> [{ name, from, to }], split on top-level commas.
function attributesIn(masked, from, to) {
  const out = [];
  let start = from;
  let depth = 0;
  for (let k = from; k <= to; k++) {
    const c = masked[k];
    if (k === to || (c === "," && depth === 0)) {
      const m = new RegExp(
        `^\\s*(?:\\w+\\s*:(?!:)\\s*)?((?:${ID}\\s*(?:\\.|::)\\s*)*)(${ID})`,
        "u",
      ).exec(masked.slice(start, k));
      if (m) {
        const at = start + m[0].length - m[2].length;
        out.push({ name: m[2].replace(/Attribute$/, ""), from: at, to: k });
      }
      start = k + 1;
    } else if (CLOSES[c]) depth++;
    else if (c === "]" || c === ")" || c === "}") depth--;
  }
  return out;
}

/**
 * The attributed declarations of a masked C# file:
 * { tests: [{ method, attr, from, to }], skips } — one entry per test attribute, [from, to) being the
 * attribute's own text. `skips` counts every marker that keeps a test from running or failing.
 */
export function csTests(masked) {
  const tests = [];
  let skips = [...masked.matchAll(SKIP_CODE_RE)].length;
  let prev = "";
  let k = 0;
  while (k < masked.length) {
    const c = masked[k];
    if (/\s/.test(c)) {
      k++;
      continue;
    }
    // An attribute section starts a declaration; after anything else, `[` is an index or an array.
    if (c !== "[" || !(prev === "" || "{};".includes(prev))) {
      prev = c;
      k++;
      continue;
    }
    const attrs = [];
    while (masked[k] === "[") {
      const end = closeOf(masked, k);
      if (end < 0) return { tests, skips, error: "unbalanced attribute brackets" };
      attrs.push(...attributesIn(masked, k + 1, end));
      k = end + 1;
      while (/\s/.test(masked[k] ?? "")) k++;
    }
    const sig = /^[^({;=]*\(/.exec(masked.slice(k));
    const method = sig && new RegExp(`(${ID})\\s*(?:<[^()]*>\\s*)?\\($`, "u").exec(sig[0])?.[1];
    for (const a of attrs) {
      const args = masked.slice(a.from, a.to);
      if (SKIP_ATTRS.has(a.name) || (TEST_ATTRS.has(a.name) && SKIP_ARG_RE.test(args))) skips++;
      if (TEST_ATTRS.has(a.name) && method)
        tests.push({ method, attr: a.name, from: a.from, to: a.to });
    }
    prev = "]";
  }
  return { tests, skips, error: null };
}

const DECL_RE = new RegExp(
  `\\b(namespace)\\s+(${ID}(?:\\s*\\.\\s*${ID})*)|\\b(class|struct|record|interface)\\s+(${ID})|[{};]`,
  "gu",
);

/** Full names of the classes a masked C# file declares: `Name.Space.Outer+Nested`. */
export function csClasses(masked) {
  const out = [];
  const stack = []; // one entry per open brace: { ns } | { cls } | {}
  let fileNs = "";
  let pending = null;
  for (const m of masked.matchAll(DECL_RE)) {
    if (m[1]) pending = { ns: m[2].replace(/\s+/g, "") };
    else if (m[3]) {
      // `where T : class` is a constraint, not a declaration.
      if (/[:,]\s*$/.test(masked.slice(0, m.index).slice(-50)) || pending?.cls) continue;
      pending = { cls: m[4] };
      const ns = [fileNs, ...stack.map((s) => s.ns)].filter(Boolean).join(".");
      const cls = [...stack.map((s) => s.cls).filter(Boolean), m[4]].join("+");
      if (m[3] !== "interface") out.push(ns ? `${ns}.${cls}` : cls);
    } else if (m[0] === "{") {
      stack.push(pending ?? {});
      pending = null;
    } else if (m[0] === "}") stack.pop();
    else {
      if (pending?.ns) fileNs = pending.ns;
      pending = null;
    }
  }
  return out;
}
