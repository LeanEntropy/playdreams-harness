import { isBanner, parseDeclaredKeys } from "../env-sync.mjs";

// A dotenv EXAMPLE (.env.example, .env.publisher.example, …) whose only upstream change since the
// trusted base is NEW keys: insert those entries (doc block + assignment line, verbatim from
// upstream) into the project's example, and nothing else. Every other dotenv change stays manual.
//
// Secret safety: only example files are ever read (isEnvExample is checked before any read), the
// project's own file is parsed for key NAMES only, and every message names keys, never values.

const ACTIVE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const COMMENTED = /^\s*#\s*([A-Za-z_][A-Za-z0-9_]*)=/;

const base = (rel) => String(rel).replaceAll("\\", "/").split("/").pop();

/** True only for a dotenv example: basename `.env…` ending in .example / .sample / .template. */
export function isEnvExample(rel) {
  const b = base(rel);
  return b.startsWith(".env") && /\.(example|sample|template)$/.test(b);
}

/** Any dotenv-named path (examples included): `.env`, `.env.local`, `.env.harness-new`, … */
export function isDotenv(rel) {
  return /(^|\/)\.env($|\.)/.test(String(rel).replaceAll("\\", "/"));
}

// The value part opens a quote it does not close on the same line.
function opensUnclosedQuote(line) {
  const v = line.slice(line.indexOf("=") + 1).trimStart();
  const q = v[0];
  if (q !== '"' && q !== "'") return false;
  for (let i = 1; i < v.length; i++) {
    if (v[i] === "\\" && q === '"') i++;
    else if (v[i] === q) return false;
  }
  return true;
}

/**
 * Entries of UPSTREAM example text (base or theirs): { key, line, doc[], at }. `line` is the raw
 * assignment (active or `# KEY=`); `doc` the comment block above it (parseTemplateKeys' rules).
 * null — fail closed — on a duplicate key, a multi-line quoted value, or any line that is not
 * blank, a comment or a single-line assignment.
 */
export function exampleEntries(text) {
  const lines = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""));
  const entries = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const m = l.match(ACTIVE) ?? l.match(COMMENTED);
    if (!m) {
      if (l.trim() === "" || l.trimStart().startsWith("#")) continue;
      return null;
    }
    if (seen.has(m[1]) || opensUnclosedQuote(l)) return null;
    seen.add(m[1]);
    const doc = [];
    for (let j = i - 1; j >= 0; j--) {
      const prev = lines[j];
      if (prev.trim() === "" || !prev.trimStart().startsWith("#")) break;
      if (COMMENTED.test(prev) || isBanner(prev)) break;
      doc.unshift(prev);
    }
    entries.push({ key: m[1], line: l, doc, at: i });
  }
  return { entries, lines };
}

// Key NAMES the project's example declares (active or commented). No value is captured.
function oursKeyLines(lines) {
  const at = new Map();
  lines.forEach((l, i) => {
    const m = l.match(ACTIVE) ?? l.match(COMMENTED);
    if (m && !at.has(m[1])) at.set(m[1], i);
  });
  return at;
}

const nonBlank = (lines) => lines.filter((l) => l.trim() !== "");
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * → { text, keys } or null. Needs a trusted base; null unless both upstream parses succeed, no base
 * key is gone from theirs, every shared key has identical line and doc, upstream changed nothing
 * else, and at least one key in theirs − base − ours exists.
 */
export function mergeEnvExample({ ours, base: baseText, theirs }) {
  if (baseText == null || ours == null || theirs == null) return null;
  const b = exampleEntries(baseText);
  const t = exampleEntries(theirs);
  if (!b || !t) return null;
  const tBy = new Map(t.entries.map((e) => [e.key, e]));
  for (const e of b.entries) {
    const te = tBy.get(e.key);
    if (!te || te.line !== e.line || !same(te.doc, e.doc)) return null;
  }
  const bKeys = new Set(b.entries.map((e) => e.key));
  const added = t.entries.filter((e) => !bKeys.has(e.key));
  // Upstream's ONLY change is the added entries: theirs minus them is base (blank lines aside).
  const drop = new Set();
  for (const e of added) for (let i = e.at - e.doc.length; i <= e.at; i++) drop.add(i);
  if (!same(nonBlank(t.lines.filter((_, i) => !drop.has(i))), nonBlank(b.lines))) return null;
  const oLines = String(ours).replace(/\r\n/g, "\n").split("\n");
  const declared = new Set([...parseDeclaredKeys(ours), ...oursKeyLines(oLines).keys()]);
  const fresh = added.filter((e) => !declared.has(e.key));
  if (!fresh.length) return null;
  const out = [...oLines];
  if (out.at(-1) === "") out.pop();
  for (const e of fresh) {
    const block = [...(e.doc.length ? [""] : []), ...e.doc, e.line];
    // After the project's entry of the nearest preceding theirs key (an inserted one counts).
    const at = oursKeyLines(out);
    let after = -1;
    for (let k = t.entries.indexOf(e) - 1; k >= 0 && after < 0; k--) {
      const i = at.get(t.entries[k].key);
      // Only after a line whose next line reads as a new line: a multi-line value never splits.
      if (i != null && (i + 1 >= out.length || /^\s*($|#|[A-Za-z_]\w*\s*=)/.test(out[i + 1])))
        after = i;
    }
    if (after < 0) out.push(...block);
    else out.splice(after + 1, 0, ...block);
  }
  return { text: `${out.join("\n")}\n`, keys: fresh.map((e) => e.key) };
}
