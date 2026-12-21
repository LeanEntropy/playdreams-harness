/**
 * Claude Code PreToolUse Hook: block reads of secret-bearing files.
 *
 * Stops tool calls (Read / Edit / Grep / Bash / PowerShell) from surfacing the
 * CONTENTS of `.env` files and private keys into the conversation/transcript.
 * This is defense-in-depth, layered with .gitignore and the gitleaks pre-commit
 * scan — it guards the live session; gitignore+gitleaks guard the repo.
 *
 * Block contract (matches the other harness hooks): the deny JSON ALONE on
 * stdout, exit 0 — NOT stderr + exit 2. Allow: no stdout, exit 0. Claude Code
 * ignores stdout entirely when a hook exits 2, and Codex ignores exit 2
 * altogether (it fails OPEN there), so JSON-on-exit-0 is the portable contract.
 *
 * Design note: the Read/Edit/Grep PATH checks are fully strict — any secret-file
 * path is blocked. For command tools (Bash/PowerShell) a MENTION is not a READ, but
 * NO secret read may slip through. commandTouchesSecret decides in three layers, all
 * failing toward BLOCK: (1) PRECISE — the genuine read operands from the shared
 * bash-io-targets extractor (a secret inside a grep/regex PATTERN, an attribute access
 * `config.KEY`, or a different segment is not a read operand — no false positive);
 * (2) INLINE — a read call (`readFileSync`/`open`/…) whose argument region names a
 * secret; (3) FALLBACK — an UNRESOLVABLE construct (`eval`, `bash -c "$CMD"`, a
 * variable-held target, an unrecursed substitution) plus any secret mention. So
 * `v.env`, `(...).env.Prop`, `grep '.env' somefile`, `git commit -m "… .env …"` and
 * `python <<PY … open('img.png') … PY` pass, while `cat .env`, `gc "$p\.env"`,
 * `cat release.jks`, `grep X .env`, `< .env`, `cat <>.env`, `dd if=.env`,
 * `Get-Content .env,x`, `git show HEAD:.env`, `` echo `cat .env` `` and inline
 * `open(r'.env')` block. Escape hatch: run it yourself with the `!` prefix.
 * To change what's protected, edit TEMPLATE_WORD / SIDECAR_SUFFIX / the patterns below.
 *
 * KNOWN MISSES — this is a casual-read GUARDRAIL with a `!` escape hatch, not an attacker-proof
 * boundary. Path tools and existing Bash operands are judged by the file they resolve to, so a
 * symlink or an 8.3 short name (ENV~1) cannot rename a secret, and Win32 spellings — trailing dots or
 * spaces (`.env.`, `.env `) and NTFS streams (`.env::$DATA`, `.env:s`) — are judged as the name they
 * open, on every platform. These are spelling-based like the sibling gates and NONE is introduced by this change
 * (the old whole-string code missed them too): command prefixes / assignments / compound syntax that
 * relocate the read verb (`env`, `X=1 cmd`, `time`, `!`, `{ … }`, `if…then`); a reader outside
 * READ_VERBS (`wc .env`); non-literal obfuscation of the name (`.e[n]v`, `.{env}`, ANSI-C `$'…'`,
 * `.\env`); and `grep -f FILE` (the pattern-file option). A determined caller can always read a file;
 * the point is to stop it landing in the transcript by ACCIDENT. It is one layer of several (Keys plan
 * G7): Claude Code's own `permissions.deny` rules for `.env` / `.env.local` (stock settings.json) and
 * the linked publisher file (settings.local.json, written at set-up) sit beside it, and an internal
 * error here fails CLOSED for secret-ish input.
 */

import nodeFs from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { bashIoTargets } from "../scripts/lib/bash-io-targets.mjs";
import { operandReachesKeyFile } from "./lib/key-path-glob.mjs";
import { publisherGuard } from "./lib/publisher-path.mjs";
import { globMayMatchSecret } from "./lib/secret-glob.mjs";

// Example TEMPLATES stay readable: a name whose LAST dot-segment is a template word, optionally
// followed by ONE sidecar suffix — `.env.example`, `.env.local.example`, `x.example`,
// `.env.publisher.example.harness-new`, `.env.example.bak`. Case-sensitive, so `.ENV.EXAMPLE` stays
// secret, and `.env.example.local` stays secret (`.local` marks real values). Every other `.env` or
// `.env.<a>.<b>…` name is secret, case-insensitively. A real secret cannot be renamed INTO a template
// name without first being read, and that `cp`/`mv .env …` read is blocked below.
const TEMPLATE_WORD = /^(?:example|sample|template|dist)$/;
const SIDECAR_SUFFIX = /^(?:harness-new|bak|orig)$/;
export function isTemplateName(raw) {
  const segs = String(raw).split(".");
  let end = segs.length;
  if (end > 2 && SIDECAR_SUFFIX.test(segs[end - 1])) end--;
  return end >= 2 && TEMPLATE_WORD.test(segs[end - 1]);
}
const ENV_NAME = /^\.env(?:\.[\w-]+)*$/i;

// Signing/credential material this harness's own release lane handles: .p8 (Apple App
// Store Connect), .jks/.keystore (Android signing), service-account*.json (Google Play).
const KEY_EXT = "pem|key|p12|pfx|p8|jks|keystore";
const KEY_FILE = new RegExp(`\\.(${KEY_EXT})$`, "i");
const KEY_NAME = /^(id_rsa|id_ed25519|id_ecdsa|id_dsa)$/i;
const SERVICE_ACCOUNT = /service[-_]account[\w.-]*\.json$/i;
// The user's PD key file, its device-flow `.pending` sibling and the writer's temp files.
const PD_KEY_FILE = /^pd-key\.json(?:\.[\w-]+)*$/i;

// Win32 opens `.env.`, `.env ` and `.env::$DATA` (an NTFS stream) as `.env`: judge the name with its
// stream suffix cut off and trailing dots/spaces stripped. Applied on every platform (fail-closed).
const win32Name = (raw) => {
  const colon = raw.indexOf(":");
  return (colon > 0 ? raw.slice(0, colon) : raw).replace(/[. ]+$/, "");
};

function nameIsSecret(raw) {
  const n = win32Name(raw);
  return rawNameIsSecret(raw) || (n !== raw && n !== "" && rawNameIsSecret(n));
}

function rawNameIsSecret(raw) {
  if (isTemplateName(raw)) return false;
  if (ENV_NAME.test(raw)) return true;
  const name = raw.toLowerCase();
  if (KEY_FILE.test(name) || KEY_NAME.test(name) || SERVICE_ACCOUNT.test(name)) return true;
  if (PD_KEY_FILE.test(name)) return true;
  return name === ".npmrc" || name === "credentials";
}
const isLink = (p, fs) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

// Secret if the basename is — or, for ANY EXISTING path, if its canonical path's basename is: a
// symlink named notes.txt or .env.example that points at .env is still .env, and so is an 8.3 short
// name (ENV~1) that the canonical long-name path spells out.
// `opts.publisher(path)` adds the project's declared publisher file, whatever its name.
export function isSecretPath(p, opts = {}) {
  return pathIs(p, (n) => nameIsSecret(basename(n)) || Boolean(opts.publisher?.(n)), opts);
}

/**
 * The path logic every read gate shares (studio-secret-gate.mjs too): `test` is asked about the path
 * as spelled (slashes normalized) and, for ANY EXISTING path, about its canonical path, so a symlink
 * or an 8.3 short name cannot rename the protected file. A dangling or unreadable link cannot be
 * proved harmless, so it counts as a match.
 */
export function pathIs(p, test, { fs = nodeFs, cwd = process.cwd() } = {}) {
  if (!p) return false;
  const s = String(p);
  if (test(s.replaceAll("\\", "/"))) return true;
  const abs = isAbsolute(s) ? s : resolve(cwd, s);
  try {
    return test(fs.realpathSync.native(abs).replaceAll("\\", "/"));
  } catch {
    return isLink(abs, fs);
  }
}

// A secret token counts only at a path/argument BOUNDARY (start, or after whitespace ' " = : , ( `
// / \) — never after a word char or ) ] }, which mark a property access (v.env, item.key). Used by
// the inline-region and fail-closed layers below, NOT the precise operand layer.
const BOUNDARY = "(?:^|[\\s'\"=:,(`\\\\/])";
export function mentionsSecret(text) {
  const s = String(text ?? "");
  const envRe = new RegExp(`${BOUNDARY}(\\.env(?:\\.[A-Za-z0-9_-]+)*)\\b`, "gi");
  for (const m of s.matchAll(envRe)) if (!isTemplateName(m[1])) return true;
  if (new RegExp(`${BOUNDARY}[\\w.-]+\\.(${KEY_EXT})\\b`, "i").test(s)) return true;
  if (new RegExp(`${BOUNDARY}[\\w.-]*service[-_]account[\\w.-]*\\.json\\b`, "i").test(s))
    return true;
  if (/\b(id_rsa|id_ed25519|id_ecdsa|id_dsa)\b/.test(s)) return true;
  if (new RegExp(`${BOUNDARY}(?:\\.npmrc|credentials)\\b`, "i").test(s)) return true;
  if (new RegExp(`${BOUNDARY}pd-key\\.json\\b`, "i").test(s)) return true;
  return false;
}

// Inline read call (`open(`, `readFileSync(`, …) whose ARGUMENT REGION names a secret ANYWHERE — a
// raw string, template literal, concatenation or `os.path.join(...)`, not just a bare literal. This
// is fail-CLOSED on purpose: over-blocking inline scratch that literally names a secret is fine, a
// missed secret read is a leak. `open('img.png')` still passes (its region names no secret).
const READ_CALL_OPEN =
  /\b(?:readfile|readfilesync|createreadstream|read_text|read_bytes|readalltext|readalllines|get_contents|open)\s*\(/gi;
export function inlineReadsMatching(cmd, mentions = mentionsSecret) {
  const s = String(cmd);
  for (const m of s.matchAll(READ_CALL_OPEN)) {
    let depth = 1;
    let j = m.index + m[0].length;
    for (; j < s.length && depth > 0; j++) {
      if (s[j] === "(") depth++;
      else if (s[j] === ")") depth--;
    }
    if (mentions(s.slice(m.index + m[0].length, depth === 0 ? j - 1 : j))) return true;
  }
  return false;
}

// A glob whose STEM (after stripping trailing `[...]`/`{...}` groups and trailing `* ? .`) is a
// secret path — `cat .env*` / `.env.*` / `.env?` read the secret, but `.environment` must not match
// (its stem is not a secret path). A paren group (extglob `.env@(.local)`, zsh qualifier `.env(.)`)
// strips like a set. Read operands go through this in the precise layer.
function globStemIsSecret(t) {
  const stem = String(t)
    .replace(/(?:\[[^\]]*\]|\{[^}]*\}|[@!+*?]?\([^)]*\))+$/, "")
    .replace(/[*?.]+$/, "");
  return stem !== String(t) && isSecretPath(stem);
}

// A read operand that could reach a PD key file. Any file named pd-key.json is one (the override must
// carry that name), so a last-segment glob whose literal stem is a prefix of it (`pd*`, `pd-k?y.json`)
// blocks wherever it points; everything else is matched against the real key paths
// (lib/key-path-glob.mjs).
const GLOB_CHAR = /[*?[{(]/;
function mayReachKeyFile(t, opts) {
  const last = String(t).replaceAll("\\", "/").split("/").at(-1);
  if (GLOB_CHAR.test(last)) {
    const stem = last.slice(0, last.search(GLOB_CHAR)).toLowerCase();
    if (stem && "pd-key.json".startsWith(stem)) return true;
  }
  return operandReachesKeyFile(t, opts);
}

// The extractor splits `{a,b}` at the comma and, outside PowerShell syntax, eats backslashes; judge
// the raw whitespace-delimited word each read operand came from as well.
function rawOperands(cmd, targets) {
  const words = String(cmd)
    .split(/[\s;|&()<>]+/)
    .map((w) => w.replace(/^["']+|["']+$/g, ""));
  const flat = (s) => s.replaceAll("\\", "");
  return words.filter(
    (w) => w && targets.some((t) => t.length > 1 && (w.includes(t) || flat(w).includes(flat(t)))),
  );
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

// True if a shell command READS a secret FILE. Three layers, all fail toward BLOCK:
//   1. PRECISE — the genuine read operands from the shared extractor (a secret inside a grep/regex
//      pattern, an attribute access, or a different segment is NOT a read operand). cp/mv operands
//      count (a copy exfiltrates). Attached (`if=.env`), comma-separated, `<>` and `` `…` ``/`$(…)`
//      substitution reads are all resolved by the extractor.
//   2. INLINE — a read call whose argument region names a secret (fail-closed).
//   3. FALLBACK — an UNRESOLVABLE construct plus ANY secret mention: block rather than risk a miss.
//      This is what guarantees no-loosening for forms the parser cannot enumerate (`eval`,
//      `bash -c "$CMD"`, a variable-held target, an unrecursed substitution).
export function commandTouchesSecret(cmd, opts = {}) {
  if (!cmd) return false;
  const { readTargets } = bashIoTargets(cmd);
  if (readTargets.some((t) => isSecretPath(t, opts) || globStemIsSecret(t))) return true;
  if ([...readTargets, ...rawOperands(cmd, readTargets)].some((t) => mayReachKeyFile(t, opts)))
    return true;
  const mentions = (t) => mentionsSecret(t) || Boolean(opts.publisherMention?.(t));
  if (inlineReadsMatching(cmd, mentions)) return true;
  if (hasUnresolvableConstruct(cmd) && mentions(cmd)) return true;
  return false;
}

const REASON =
  "BLOCKED: this would surface secret file contents (.env / private key / signing key) " +
  "into the conversation. " +
  "If you genuinely need it, run the command yourself with the `!` prefix in the prompt. " +
  "Adjust protection in .playdreams/hooks/block-secret-reads.mjs.";

// FAIL CLOSED (studio Keys plan G7): an internal error blocks a call whose input names a secret-ish
// file, and any Grep with a glob, instead of the dispatcher's per-core fail-open. Spelling-based.
const SECRETISH =
  /\.env|publisher|pd-key|\.(?:pem|key|p12|pfx|p8|jks|keystore)\b|service[-_]account|credentials|\.npmrc|id_(?:rsa|ed25519|ecdsa|dsa)/i;
function failClosed(tool, ti) {
  try {
    if (tool === "Grep" && ti?.glob) return { block: true, reason: REASON };
    return SECRETISH.test(JSON.stringify(ti ?? {}))
      ? { block: true, reason: REASON }
      : { block: false };
  } catch {
    return { block: true, reason: REASON };
  }
}

/** `deps.guard` is a test seam for the publisher lookup (lib/publisher-path.mjs). */
export function decide(payload, { guard = publisherGuard } = {}) {
  const tool = payload?.tool_name ?? "";
  const ti = payload?.tool_input ?? {};
  if (!["Read", "Edit", "Grep", "Bash", "PowerShell"].includes(tool)) return { block: false };
  try {
    const cwd = payload?.cwd || process.cwd();
    // The declared publisher file is secret whatever its name (lib/publisher-path.mjs, no spawn).
    const pub = guard(cwd);
    const opts = { cwd, publisher: pub.matches, publisherMention: pub.mentions };
    if ((tool === "Read" || tool === "Edit") && isSecretPath(ti.file_path, opts))
      return { block: true, reason: REASON };
    // A recursive Grep skips .env (hidden, git-ignored), but a glob overrides that (lib/secret-glob.mjs).
    if (tool === "Grep" && (isSecretPath(ti.path, opts) || globMayMatchSecret(ti.glob, pub.names)))
      return { block: true, reason: REASON };
    if ((tool === "Bash" || tool === "PowerShell") && commandTouchesSecret(ti.command, opts))
      return { block: true, reason: REASON };
    return { block: false };
  } catch {
    return failClosed(tool, ti);
  }
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (!d.block) process.exit(0);
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
