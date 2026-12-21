// The static writer-coverage scan of plan 2026-11-18 §9.3 (Task 10), as a module its test runs over
// the real art writer modules and over planted sources. For every fs write call it judges the path
// argument (the destination for copy/rename/link): accepted when it comes from a write-root call
// (resolveWritePath / resolveWriteAbs / resolveStatePath / cliWritePath / safeRepoPath with
// `out: true`) or a studio-home path helper (paths, storeRoot, registryPaths, the project temp
// helpers), directly or through the last assignment of the variable it names, or when the call
// carries a `// write-root: <reason>` annotation (a library function whose callers route the path).
// A heuristic tripwire, not a type system: it fails a NEW unrouted write, which is its job.

const WRITE_CALL =
  /\b(writeFileSync|appendFileSync|copyFileSync|renameSync|mkdirSync|rmSync|unlinkSync|cpSync|symlinkSync|linkSync|truncateSync|createWriteStream|writeFile|appendFile|copyFile)\s*\(/g;
const DEST_SECOND = new Set([
  "copyFileSync",
  "renameSync",
  "cpSync",
  "symlinkSync",
  "linkSync",
  "copyFile",
]);
const WRAPPERS = /^(dirname|join|resolve|normalize|String)\s*\(/;
export const CHECKOUT_SOURCES = [
  "resolveWritePath",
  "resolveWriteAbs",
  "resolveStatePath",
  "cliWritePath",
  "paths",
  "storeRoot",
  "registryPaths",
  "makeProjectTempDir",
  "projectTempFile",
];
export const STORE_SOURCES = ["paths", "storeRoot", "assertContained", "makeProjectTempDir"];
const ANNOTATION = /\/\/\s*write-root:\s*\S/;

/** The text of the call whose `(` is at `open` in `text`, split into top-level arguments. */
function argsAt(text, open) {
  let depth = 0;
  let cur = "";
  const out = [];
  let quote = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === quote && text[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    if ("([{".includes(ch)) depth++;
    if (")]}".includes(ch)) depth--;
    if (depth === 0) {
      out.push(cur.slice(1));
      return out.map((a) => a.trim());
    }
    if (ch === "," && depth === 1) {
      out.push(cur.slice(1));
      cur = "(";
      continue;
    }
    cur += ch;
  }
  return out.map((a) => a.trim());
}

/** Lines from `i` joined until the parentheses balance (an assignment or call spanning lines). */
function stretch(lines, i, from = 0) {
  let text = lines[i].slice(from);
  for (let j = i + 1, d = 0; j < Math.min(lines.length, i + 12); j++) {
    d = (text.match(/[([{]/g) ?? []).length - (text.match(/[)\]}]/g) ?? []).length;
    if (d <= 0) break;
    text += `\n${lines[j]}`;
  }
  return text;
}

function lastAssignment(lines, name, before) {
  const esc = name.replace(/\$/g, "\\$");
  const res = [
    new RegExp(`\\b(?:const|let|var)\\s+${esc}\\s*=\\s*`),
    new RegExp(`(?:^|[^.\\w$])${esc}\\s*=(?!=)\\s*`),
    new RegExp(`for\\s*\\(\\s*(?:const|let)\\s+${esc}\\s+of\\s+`),
    new RegExp(`\\{[^}]*\\b${esc}\\b[^}]*\\}\\s*=\\s*`),
  ];
  for (let i = before - 1; i >= 0; i--) {
    if (/^\s*(\/\/|\*)/.test(lines[i])) continue;
    for (const re of res) {
      const m = re.exec(lines[i]);
      if (!m) continue;
      const expr = stretch(lines, i, m.index + m[0].length).trim();
      if (/^(null|undefined)\b/.test(expr)) continue;
      return { expr, line: i };
    }
  }
  return null;
}

/** Whether `expr` (at line `at`) is a routed path; `depth` bounds the chase through variables. */
function routed(lines, expr, at, sources, allow, depth = 0) {
  if (depth > 6) return false;
  const s = expr.trim().replace(/^(await\s+|\.\.\.|\(|\[)+/, "");
  const call = new RegExp(`^(${sources.join("|")})\\s*\\(`).exec(s);
  if (call) return true;
  if (/^safeRepoPath\s*\(/.test(s)) return /out:\s*true/.test(s);
  if (WRAPPERS.test(s)) {
    const first = argsAt(s, s.indexOf("("))[0] ?? "";
    return routed(lines, first, at, sources, allow, depth + 1);
  }
  const id = /^([A-Za-z_$][\w$]*)/.exec(s)?.[1];
  if (!id) return false;
  if (allow.has(id)) return true;
  const a = lastAssignment(lines, id, at);
  return a ? routed(lines, a.expr, a.line, sources, allow, depth + 1) : false;
}

/**
 * scanSource(text, { sources, allow }) → [{ line, call, dest }] — every fs write call whose
 * destination is not routed. `allow` names identifiers accepted as routed, each with a reason in
 * the caller (a store module's `p` = paths(root) passed in, say).
 */
export function scanSource(text, { sources = CHECKOUT_SOURCES, allow = new Map() } = {}) {
  const lines = String(text).split(/\r?\n/);
  const out = [];
  for (const [i, line] of lines.entries()) {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
    for (const m of line.matchAll(WRITE_CALL)) {
      const before = line.slice(0, m.index);
      if (/function\s*$/.test(before) || /\bfunction\s+$/.test(before)) continue;
      if (ANNOTATION.test(line) || ANNOTATION.test(lines[i - 1] ?? "")) continue;
      const text2 = stretch(lines, i, m.index);
      const args = argsAt(text2, text2.indexOf("("));
      const dest = args[DEST_SECOND.has(m[1]) ? 1 : 0] ?? "";
      if (!routed(lines, dest, i, sources, allow)) out.push({ line: i + 1, call: m[1], dest });
    }
  }
  return out;
}
