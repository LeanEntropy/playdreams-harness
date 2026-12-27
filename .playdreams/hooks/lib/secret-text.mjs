// The text layers of block-secret-reads.mjs: does a command MENTION a secret file, does inline code
// open one, and does it hold a construct the parser cannot resolve. Spelling only, no fs.
import { GuardLimit } from "../../scripts/lib/guard-limits.mjs";
import { isTemplateName, KEY_EXT, TOKEN_FILES } from "./secret-names.mjs";

// A secret token counts only at a path/argument BOUNDARY (start, or after whitespace ' " = : , ( `
// / \) — never after a word char or ) ] }, which mark a property access (v.env, item.key). Used by
// the inline-region and fail-closed layers below, NOT the precise operand layer.
const BOUNDARY = "(?:^|[\\s'\"=:,(`\\\\/])";
const TOKEN_FILE = new RegExp(
  `${BOUNDARY}(?:${TOKEN_FILES})(?![\\w-]|\\.(?:example|sample|template|dist)\\b)`,
  "i",
);
export function mentionsSecret(text) {
  const s = String(text ?? "");
  const envRe = new RegExp(`${BOUNDARY}(\\.env(?:\\.[A-Za-z0-9_-]+)*)\\b`, "gi");
  for (const m of s.matchAll(envRe)) if (!isTemplateName(m[1])) return true;
  if (new RegExp(`${BOUNDARY}[\\w.-]+\\.(${KEY_EXT})\\b`, "i").test(s)) return true;
  if (new RegExp(`${BOUNDARY}[\\w.-]*service[-_]account[\\w.-]*\\.json\\b`, "i").test(s))
    return true;
  if (/\b(id_rsa|id_ed25519|id_ecdsa|id_dsa)\b/.test(s)) return true;
  if (TOKEN_FILE.test(s)) return true;
  if (new RegExp(`${BOUNDARY}(?:\\.npmrc|credentials)\\b`, "i").test(s)) return true;
  if (new RegExp(`${BOUNDARY}pd-key\\.json\\b`, "i").test(s)) return true;
  return false;
}

// Inline read call (`open(`, `readFileSync(`, …) whose ARGUMENT REGION names a secret ANYWHERE — a
// raw string, template literal, concatenation or `os.path.join(...)`, not just a bare literal. This
// is fail-CLOSED on purpose: over-blocking inline scratch that literally names a secret is fine, a
// missed secret read is a leak. `open('img.png')` still passes (its region names no secret).
const MAX_READ = 5_000_000;
const READ_CALL_OPEN =
  /\b(?:readfile|readfilesync|createreadstream|read_text|read_bytes|readalltext|readalllines|get_contents|open)\s*\(/gi;
export function inlineReadsMatching(cmd, mentions = mentionsSecret) {
  const s = String(cmd);
  let read = 0; // `open(open(open(…`: each one is read to its end
  for (const m of s.matchAll(READ_CALL_OPEN)) {
    let depth = 1;
    let j = m.index + m[0].length;
    for (; j < s.length && depth > 0; j++) {
      if (s[j] === "(") depth++;
      else if (s[j] === ")") depth--;
    }
    read += j - m.index;
    if (read > MAX_READ) throw new GuardLimit();
    if (mentions(s.slice(m.index + m[0].length, depth === 0 ? j - 1 : j))) return true;
  }
  return false;
}

// Constructs the parser cannot resolve to a concrete file: command/variable expansion, `eval`, a
// shell interpreter (`bash/sh/zsh -c`, `pwsh/powershell -Command`) running a string, and a shell
// interpreter fed a HEREDOC (`bash <<EOF … EOF`) whose body stripHeredocs removed. Interpreter inline
// code (`python -c`, `node -e`) is deliberately NOT here — it is handled by inlineReadsMatching.
const SHELL_INTERP = "(?:bash|zsh|dash|ksh|pwsh|powershell|sh)";
export function hasUnresolvableConstruct(s) {
  if (/`|\$\(|\$\{|\$[A-Za-z_]|%[^%\s]+%/.test(s)) return true;
  if (/(?:^|[\s;&|(])eval(?:\s|$)/i.test(s)) return true;
  if (
    new RegExp(
      `(?:^|[\\s;&|(/\\\\])${SHELL_INTERP}(?:\\.exe)?\\s[^\\n]*?\\s-c(?:ommand)?\\b`,
      "i",
    ).test(s)
  )
    return true;
  if (new RegExp(`(?:^|[\\s;&|(/\\\\])${SHELL_INTERP}(?:\\.exe)?\\s[^\\n]*<<`, "i").test(s))
    return true;
  return false;
}
