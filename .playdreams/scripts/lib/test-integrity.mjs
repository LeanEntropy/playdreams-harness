// Test integrity (plan 8.1, safeguard 3) — PURE. A snapshot of an acceptance-test file taken at its
// RED run, and the diff that says whether the file was weakened since. After the red, a test may only
// GROW: every test function and every assertion recorded at the red must still be there, and no
// skip/pending marker may appear that was not there. Anything else is a weakened test, refused.
//
// SYNTAX-AWARE for JavaScript/TypeScript (node:test, jest, vitest), GDScript (GUT) and C# (NUnit and
// the Unity Test Framework) through lib/test-lexer.mjs: comments are not code (a test wrapped in /* */ or `#` is gone), strings are not
// code (an "assert" inside a string is no assertion), and an assertion is its WHOLE call expression —
// `assert.equal(\n  total,\n  5\n)` is recorded as `assert.equal(total,5)`, so changing its expected
// argument on another line is caught. Formatting (whitespace, trailing commas) never counts.
//
// CONSERVATIVE: a file the lexer cannot read with confidence (unterminated string/comment, an
// assertion call with unbalanced parentheses) or a language it does not support is UNPARSEABLE —
// hollow at red, a violation at audit. Never a pass.
//
// What it does NOT catch alone: an assertion kept verbatim but made unreachable. The runner evidence
// (lib/test-runners.mjs) closes that half: every red-recorded case must run and pass at green.
import { langOf, lex } from "./test-lexer.mjs";
import { ASSERT_START_CS, csTests } from "./test-lexer-cs.mjs";

export const SNAPSHOT_VERSION = 2;

const TEST_FN_RE = {
  gd: /^\s*func\s+(test_\w+)\s*\(/,
  js: /\b(?:test|it)\s*\(\s*(["'`])((?:(?!\1).)+)\1/,
};
const ASSERT_START_RE = {
  cs: ASSERT_START_CS,
  gd: /\b(assert\w*)\s*\(/g,
  js: /\b(assert\w*(?:\s*\.\s*\w+)*|expect)\s*\(/g,
};
const SKIP_RE =
  /\bpending\s*\(|\bskip_script\b|\bskip_if_\w+|\.skip\b|\.todo\b|\bxit\s*\(|\bxtest\s*\(|\bxdescribe\s*\(|\bskip\s*:\s*(?:true|["'`])|\btodo\s*:\s*(?:true|["'`])|\bt\.skip\s*\(/;

/** Index of the `)` matching the `(` at `open` in masked text, or -1. */
function closeParen(masked, open) {
  let depth = 0;
  for (let k = open; k < masked.length; k++) {
    const ch = masked[k];
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return k;
  }
  return -1;
}

// `expect(x)` continues through `.not.toBe(y)` / `.resolves.toEqual(z)`.
function chainEnd(masked, end) {
  let k = end;
  for (;;) {
    const m = /^\s*\.\s*[A-Za-z_$][\w$]*/.exec(masked.slice(k + 1, k + 200));
    if (!m) return k;
    let next = k + 1 + m[0].length;
    const call = /^\s*\(/.exec(masked.slice(next, next + 50));
    if (call) {
      const close = closeParen(masked, next + call[0].length - 1);
      if (close < 0) return -1;
      next = close;
    } else next -= 1;
    k = next;
  }
}

// The expression as text, with whitespace outside strings dropped and trailing commas removed.
function normalize(code, inStr, from, to) {
  const out = [];
  for (let k = from; k <= to; k++) {
    const ch = code[k];
    if (!inStr[k]) {
      if (/\s/.test(ch)) continue;
      if (ch === "\\" && /^\r?\n/.test(code.slice(k + 1, k + 3))) continue;
      if (/[)\]}]/.test(ch) && out.at(-1)?.ch === "," && !out.at(-1).s) out.pop();
    }
    out.push({ ch, s: inStr[k] });
  }
  return out.map((o) => o.ch).join("");
}

const lineAt = (text, offset) => text.slice(0, offset).split("\n").length;

// JS and GDScript declare a test on one line.
function lineTests(lx, lang) {
  const maskedLines = lx.masked.split("\n");
  const tests = [];
  let skips = 0;
  lx.code.split("\n").forEach((line, i) => {
    const m = TEST_FN_RE[lang].exec(line);
    // the keyword must be code, not string content (masked keeps code characters only)
    if (m && maskedLines[i].slice(m.index, m.index + 2) === line.slice(m.index, m.index + 2))
      tests.push(m[2] ?? m[1]);
    if (SKIP_RE.test(maskedLines[i])) skips++;
  });
  return { tests, asserts: [], skips, error: null };
}

// C#: each parameter set is a test of its own, and an ExpectedResult is an assertion.
function attributeTests(lx) {
  const { tests, skips, error } = csTests(lx.masked);
  const named = tests.map((t) => ({ ...t, text: normalize(lx.code, lx.inStr, t.from, t.to - 1) }));
  return {
    tests: named.map((t) => (/^TestCase/.test(t.attr) ? `${t.method} [${t.text}]` : t.method)),
    asserts: named
      .filter((t) => /\bExpectedResult\s*=/.test(lx.masked.slice(t.from, t.to)))
      .map((t) => `${t.method} [${t.text}]`),
    skips,
    error,
  };
}

/**
 * { v, lang, tests: string[], asserts: string[], skips: number, unparsed: string|null } for one file.
 * `fileOrLang` is the file path (its extension picks the language) or "js" / "gd" / "cs".
 */
export function snapshotText(text, fileOrLang) {
  const lang = Object.hasOwn(ASSERT_START_RE, fileOrLang ?? "") ? fileOrLang : langOf(fileOrLang);
  const empty = { v: SNAPSHOT_VERSION, lang, tests: [], asserts: [], skips: 0 };
  if (!lang)
    return {
      ...empty,
      unparsed: `unsupported test language (${fileOrLang ?? "?"}): JS/TS, GDScript or C# only`,
    };
  const lx = lex(text, lang);
  if (lx.error) return { ...empty, unparsed: lx.error };
  const found = lang === "cs" ? attributeTests(lx) : lineTests(lx, lang);
  if (found.error) return { ...empty, unparsed: found.error };
  const { tests, asserts, skips } = found;
  for (const m of lx.masked.matchAll(ASSERT_START_RE[lang])) {
    const open = m.index + m[0].length - 1;
    let end = closeParen(lx.masked, open);
    if (end >= 0 && m[1] === "expect") end = chainEnd(lx.masked, end);
    if (end < 0)
      return {
        ...empty,
        unparsed: `unbalanced assertion call at line ${lineAt(lx.code, m.index)}`,
      };
    asserts.push(normalize(lx.code, lx.inStr, m.index, end));
  }
  return { ...empty, tests, asserts, skips, unparsed: null };
}

/** Is a snapshot hollow — unparseable, no test function, or no assertion — so a red proves nothing? */
export function hollowReason(snap) {
  if (snap.unparsed) return `unparseable: ${snap.unparsed}`;
  if (!snap.tests.length) return "no test function found";
  if (!snap.asserts.length) return "no assertion found";
  return null;
}

function multisetMissing(before, after) {
  const left = new Map();
  for (const a of after) left.set(a, (left.get(a) ?? 0) + 1);
  const missing = [];
  for (const b of before) {
    const n = left.get(b) ?? 0;
    if (n > 0) left.set(b, n - 1);
    else missing.push(b);
  }
  return missing;
}

/**
 * Violations of one file against its red snapshot. `afterText` null = the file is gone.
 * -> [{ file, kind: "deleted"|"unparseable"|"stale-snapshot"|"test-removed"|"assert-removed"|"skip-added", detail }]
 */
export function integrityViolations(file, before, afterText) {
  if (afterText == null) return [{ file, kind: "deleted", detail: "acceptance test file deleted" }];
  if (before?.v !== SNAPSHOT_VERSION)
    return [
      {
        file,
        kind: "stale-snapshot",
        detail: "red snapshot predates the syntax-aware audit — re-run test-first.mjs red",
      },
    ];
  const after = snapshotText(afterText, file);
  if (after.unparsed)
    return [{ file, kind: "unparseable", detail: `cannot audit the file: ${after.unparsed}` }];
  const out = [];
  for (const t of multisetMissing(before.tests, after.tests))
    out.push({ file, kind: "test-removed", detail: `test ${t} removed or renamed` });
  for (const a of multisetMissing(before.asserts, after.asserts))
    out.push({ file, kind: "assert-removed", detail: `assertion removed or loosened: ${a}` });
  if (after.skips > before.skips)
    out.push({
      file,
      kind: "skip-added",
      detail: `${after.skips - before.skips} skip/pending marker(s) added`,
    });
  return out;
}

/** One human line per violation, for a CLI or a Stop-hook reason. */
export function formatViolations(vs) {
  return vs.map((v) => `  - ${v.file}: ${v.detail}`).join("\n");
}
