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
 * open, on every platform. Prefixes, more readers, piped names, uploads and variables in inline code
 * are lib/secret-operands.mjs; `bash -c`, a script fed to a shell and a literal `F=.env` are
 * shell-unwrap.mjs. A folder copy that takes a .env along is lib/local-copy.mjs: on this computer it runs
 * with a notice; sent elsewhere, or printed as an archive (`tar cz .`), it is refused.
 * Left open on purpose: `node --env-file=.env` (the normal way to run an app) and an archive of the
 * file itself kept here (`tar cf x .env`, `zip x .env`: a local copy, the owner's decision).
 * KNOWN LIMITS, not defects: a git alias defined on the spot; `git hash-object -w .env`; a name built at
 * runtime (`$'\\x2eenv'`, PowerShell `Join-Path . .env`); names fed to a `while read` loop; a program
 * started by another's option (`zip -TT`); a script or an archive written by an earlier command;
 * `find -exec sh -c 'cat "$1"'`; `docker build .`; a reader neither module lists.
 * An unquoted `grep .*`, which bash turns into the file names here; an apostrophe in a comment before
 * the line that reads the file; commands after `cat <<<'E'`; `trap … EXIT`; GIT_EDITOR; `env -S`;
 * `. /dev/stdin`; PowerShell backticks and cmd carets inside a name; `netlify deploy` without --dir;
 * a one-letter host in rsync or scp (`h:/x`, taken for a drive).
 * A determined caller can always read a file;
 * the point is to stop it landing in the transcript by ACCIDENT. It is one layer of several (Keys plan
 * G7): Claude Code's own `permissions.deny` rules for `.env` / `.env.local` (stock settings.json) and
 * the linked publisher file (settings.local.json, written at set-up) sit beside it, and an internal
 * error here fails CLOSED for secret-ish input.
 */

import nodeFs from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { bashIoTargets } from "../scripts/lib/bash-io-targets.mjs";
import { withPart } from "../scripts/lib/blocked-part.mjs";
import { limitDenial, limited, limitedDispatch } from "../scripts/lib/guard-limits.mjs";
import { judgeMentions } from "../scripts/lib/harmless-mentions.mjs";
import { judgeShapes } from "../scripts/lib/harmless-shapes.mjs";
import { refusedForm } from "../scripts/lib/shell-unwrap.mjs";
import { isScreen } from "./lib/archive-output.mjs";
import { clearAnswer, runGuard } from "./lib/clear-answer.mjs";
import { operandReachesKeyFile } from "./lib/key-path-glob.mjs";
import { folderCopy } from "./lib/local-copy.mjs";
import { publisherGuard } from "./lib/publisher-path.mjs";
import { globFindsSecret } from "./lib/secret-glob.mjs";
import { ENV_NAME, isTemplateName, nameIsSecret } from "./lib/secret-names.mjs";
import { printsKeys, searchedNames, showsSecret } from "./lib/secret-operands.mjs";
import {
  hasUnresolvableConstruct,
  inlineReadsMatching,
  mentionsSecret,
} from "./lib/secret-text.mjs";

export {
  hasUnresolvableConstruct,
  inlineReadsMatching,
  isTemplateName,
  limitDenial,
  limitedDispatch, // the art dispatcher loads no other guard module
  mentionsSecret,
  runGuard,
  withPart,
};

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
    // The screen, when it is a pipe (`/dev/stdout` on Linux): a link that leads to no file, and no secret.
    return !isScreen(s) && isLink(abs, fs);
  }
}

// A glob whose STEM (after stripping trailing `[...]`/`{...}` groups and trailing `* ? .`) is a
// secret path — `cat .env*` / `.env.*` / `.env?` read the secret, but `.environment` must not match
// (its stem is not a secret path). A paren group (extglob `.env@(.local)`, zsh qualifier `.env(.)`)
// strips like a set. Read operands go through this in the precise layer.
function globStemIsSecret(t) {
  if (/(?:^|[\\/])\*\.env$/i.test(t)) return true; // PowerShell's `*.env` holds `.env` itself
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
  if (searchedNames(cmd, opts).some((t) => isSecretPath(t, opts) || globStemIsSecret(t)))
    return true;
  if (showsSecret(cmd, (p) => isSecretPath(p, opts), opts)) return true;
  const mentions = (t) => mentionsSecret(t) || Boolean(opts.publisherMention?.(t));
  if (inlineReadsMatching(cmd, mentions)) return true;
  if (hasUnresolvableConstruct(cmd) && mentions(cmd)) return true;
  return false;
}

const REASON =
  "BLOCKED: this would read, copy, send or replace a secret file (.env / private key / signing key), " +
  "so to allow it the user runs the command with the `!` prefix in the prompt.\n" +
  "Protected names: .playdreams/hooks/lib/secret-names.mjs.";
const KEYS_REASON =
  "BLOCKED: this filter prints the session's environment variables, keys included, so to allow it the " +
  "user runs the command with the `!` prefix in the prompt.\nA field is fine: `.env`, `.environments[]`.";
const SENT_REASON = (files) =>
  `BLOCKED: this would send ${files.join(", ")} off this computer inside a folder copy, so to allow ` +
  "it the user runs the command with the `!` prefix in the prompt.\n" +
  "Leaving the file out (`--exclude .env`) needs no approval, and neither does a copy on this computer.";
const PRINT_REASON = (files) =>
  `BLOCKED: this would print ${files.join(", ")} into the conversation inside an archive, so to allow ` +
  "it the user runs the command with the `!` prefix in the prompt.\n" +
  "Writing the archive to a file on this computer, or leaving the file out (`--exclude=.env`), needs no approval.";
const COPY_NOTICE = (files) =>
  `Note: this folder copy includes ${files.join(", ")}, which holds secrets. The copy stays on this ` +
  "computer, so it runs; leave the file out before sharing the copy.";

// FAIL CLOSED (studio Keys plan G7): an internal error blocks a call whose input names a secret-ish
// file, and any Grep with a glob, instead of the dispatcher's per-core fail-open. Spelling-based.
const SECRETISH =
  /\.env|publisher|pd-key|client_secret|secrets\.json|netrc|pypirc|\.(?:pem|key|p12|pfx|p8|jks|keystore)\b|service[-_]account|credentials|\.npmrc|id_(?:rsa|ed25519|ecdsa|dsa)/i;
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

/** The folder-copy check sees no secret name in its input, so its own error must refuse, never pass. */
function checkedCopy(copyOf, command, opts) {
  try {
    return copyOf(command, opts);
  } catch (e) {
    if (limitDenial("block-secret-reads", e)) throw e;
    return { printed: ["a file that could not be checked"] };
  }
}

const grepReaches = (ti, cwd, pub) =>
  globFindsSecret(ti.glob, {
    bases: [cwd, ...(ti.path ? [resolve(cwd, ti.path)] : [])],
    extraNames: pub.names,
    isSecret: nameIsSecret,
  });

/**
 * The verdict; a refusal is lifted for a command that only mentions a name (harmless-shapes.mjs).
 * `deps` are test seams: the publisher lookup (lib/publisher-path.mjs), the folder copy check and the
 * file system the paths are looked up in.
 */
export const decide = (payload, { guard = publisherGuard, copyOf = folderCopy, fs } = {}) =>
  judgeMentions((q) => judgeShapes((p) => judge(p, guard, copyOf, fs), q), payload);

function judge(payload, guard, copyOf, fs) {
  const tool = payload?.tool_name ?? "";
  const ti = payload?.tool_input ?? {};
  if (!["Read", "Edit", "Grep", "Bash", "PowerShell"].includes(tool)) return { block: false };
  try {
    const cwd = payload?.cwd || process.cwd();
    // The declared publisher file is secret whatever its name (lib/publisher-path.mjs, no spawn).
    const pub = guard(cwd);
    const ps = tool === "PowerShell";
    const [publisher, publisherMention, publisherNames] = [pub.matches, pub.mentions, pub.names];
    const opts = { cwd, fs, ps, publisher, publisherMention, publisherNames };
    if ((tool === "Read" || tool === "Edit") && isSecretPath(ti.file_path, opts))
      return { block: true, reason: REASON };
    // A recursive Grep skips .env (hidden, git-ignored), but a glob overrides that (lib/secret-glob.mjs).
    if (tool === "Grep" && (isSecretPath(ti.path, opts) || grepReaches(ti, cwd, pub)))
      return { block: true, reason: REASON };
    if ((tool !== "Bash" && tool !== "PowerShell") || typeof ti.command !== "string")
      return { block: false };
    if (commandTouchesSecret(ti.command, opts)) return { block: true, reason: REASON };
    if (printsKeys(ti.command)) return { block: true, reason: KEYS_REASON };
    // As typed: what the copy is told to leave out counts here.
    const typed = payload.cleared ?? ti.command;
    const copy = checkedCopy(copyOf, typed, {
      cwd,
      isEnv: (n) => ENV_NAME.test(n) && !isTemplateName(n),
    });
    if (copy?.sent) return { block: true, reason: SENT_REASON(copy.sent) };
    if (copy?.printed) return { block: true, reason: PRINT_REASON(copy.printed) };
    const inner = payload.unwrapped
      ? null
      : refusedForm((p) => judge(p, guard, copyOf, fs), payload);
    if (inner?.block) return inner;
    const notice = copy ? COPY_NOTICE(copy.kept) : inner?.notice;
    return { block: false, ...(notice ? { notice } : {}) };
  } catch (e) {
    return limitDenial("block-secret-reads", e) ?? failClosed(tool, ti);
  }
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny, writeNotice } = await import("./hook-io.mjs");
  let d;
  try {
    const payload = await readStdinJson();
    d = clearAnswer(limited(payload, () => decide(payload)));
  } catch (e) {
    d = limitDenial("block-secret-reads", e) ?? { block: true, reason: REASON };
  }
  if (!d.block) {
    if (d.notice) writeNotice(d.notice);
    process.exit(0);
  }
  writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
  process.exit(0);
}
