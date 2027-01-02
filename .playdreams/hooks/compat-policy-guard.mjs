/**
 * PreToolUse (Write, Edit, NotebookEdit, Bash, PowerShell): the signed tool-compat policy and its
 * trust root are TOOL-AUTHORED — written only by the owner's compat CLI (scripts/compat.mjs, harness repo only), the
 * release step `version.mjs --bump` (signBundled) and the CI publish job, all node processes whose
 * own file writes never pass through an agent's tool hooks:
 *   <DEV>/compat/tool-compat.json (+ .sig.json)         the canonical policy (harness repo only)
 *   .playdreams/tool-compat.json (+ .sig.json)           the signed release snapshot
 *   .playdreams/compat-keys.json                         the public keys every client trusts
 * An agent that hand-edits one could forge what every project applies (or trust its own key).
 * For EVERY identity: a Write/Edit/NotebookEdit of one of them is denied. A shell command is judged on
 * its WRITE TARGETS (scripts/lib/shell-write-targets.mjs: redirects, sed -i, tee, cp/mv, rm,
 * interpreter one-liners, git checkout/restore, PowerShell write cmdlets, substitutions recursed),
 * never on a mention: it is denied when a target — or, failing safe, an operand of a command whose
 * writes cannot be seen (an unknown tool, a script file, find -exec) — has a protected file's base
 * name, or is a glob that could expand to one. A read-only command (cat, grep, find, git show, a
 * reader piped or redirected elsewhere) is never denied. The release step (version.mjs --bump)
 * names none of them on its command line, so it stays allowed.
 *
 * THREAT MODEL. A lexical check stops a COOPERATING agent, not a
 * determined one (a script file, a path built at runtime). The signing key in the owner's .env
 * remains readable by any local process; the signature check on every client is the real control
 * for remote copies, the owner's review of the release commit for the bundled one. No spawn, no fs.
 */
import nodePath from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { limitDenial } from "../scripts/lib/guard-limits.mjs";
import { judgeShapes } from "../scripts/lib/harmless-shapes.mjs";
import { onlyReads } from "../scripts/lib/only-reads-ps.mjs";
import { suspectHits } from "../scripts/lib/shell-brace-globs.mjs";
import { globHits, treeHits } from "../scripts/lib/shell-copy-targets.mjs";
import { psStreams } from "../scripts/lib/shell-lex.mjs";
import { inCache, namedText } from "../scripts/lib/shell-plain-form.mjs";
import { refusedForm } from "../scripts/lib/shell-unwrap.mjs";
import { shellWriteTargets } from "../scripts/lib/shell-write-targets.mjs";

/** An absolute path with forward slashes; on Windows without trailing dots and spaces, in lower case. */
function normalisePath(p, cwd, platform = process.platform) {
  const win = platform === "win32";
  const parts = String(p).split(/[\\/]+/);
  const cleaned = win ? parts.map((c) => (/^\.+$/.test(c) ? c : c.replace(/[. ]+$/, ""))) : parts;
  const path = win ? nodePath.win32 : nodePath.posix;
  const abs = path.resolve(cwd, cleaned.join(path.sep)).replaceAll("\\", "/");
  return win ? abs.toLowerCase() : abs;
}

const DEV = "harness-dev"; // the harness repo's dev-only dir; absent from game projects
export const PROTECTED = [
  `${DEV}/compat/tool-compat.json`,
  `${DEV}/compat/tool-compat.sig.json`,
  ".playdreams/tool-compat.json",
  ".playdreams/tool-compat.sig.json",
  ".playdreams/compat-keys.json",
];
const TREE_DIRS = [".playdreams", `${DEV}/compat`]; // the dirs that hold them
const BASENAMES = [...new Set(PROTECTED.map((r) => r.split("/").pop()))];
// A mention of a protected file, judged on the text with quotes, `+` and spaces squashed out (so
// `'compat-'+'keys.json'` still counts) — or the bare stem, which a glob or a runtime join can complete.
const MENTION = /compat-keys|tool-compat/i;

/**
 * A write target that is a protected file (base name), or a glob whose literal prefix starts at the
 * root, an ancestor of it, in a protected dir, or cannot be resolved (globHits: fail closed, never
 * matched). Any other glob (`rm dist/*.js`) is judged as the ordinary path it spells.
 */
function hitsProtected(p, cwd, platform, lost = false, globs = []) {
  if (globHits(p, cwd, TREE_DIRS, lost, globs)) return true;
  const last = normalisePath(String(p).replaceAll("\\", "/"), cwd, platform).split("/").pop();
  return BASENAMES.includes(last.toLowerCase());
}

const REASON =
  "BLOCKED (compat-policy-guard): this may write the signed tool-compat policy or its public keys, which " +
  "every project trusts, so only the harness owner changes them, with the compat CLI (OWNER-RUN: the `!` " +
  "prefix or their terminal).\nReading the files is fine.";
const deny = { block: true, reason: REASON };

function isProtected(p, payload, platform) {
  const cwd = payload?.cwd ?? process.env.HARNESS_PROJECT_DIR ?? process.cwd();
  const got = normalisePath(p, cwd, platform);
  const fold = (r) => (platform === "win32" ? r.toLowerCase() : r);
  // Any checkout's or worktree's copy is the same kind of owner state.
  return PROTECTED.some((r) => got.endsWith(`/${fold(r)}`));
}

// The line of skills/claude-review: a Claude that can only read. Only the amount may differ. Lifted
// here only: budget-guard still holds it while a budget request waits.
const CLAUDE_REVIEW =
  /^\s*claude -p "Read \.playdreams\/var\/tmp\/claude-review\.md and do what it asks\." --restricted --tools "Read,Grep,Glob" --disallowedTools "Read\(\.\/\.env\)" "Read\(\.\/\.env\.\*\)" --strict-mcp-config --model opus --max-budget-usd \d+(?:\.\d+)?\s*$/;
const reads = (command, how) => CLAUDE_REVIEW.test(command) || onlyReads(command, how);

/** The verdict; a refusal is lifted for a command that only mentions a name (harmless-shapes.mjs). */
export function decide(payload, { platform = process.platform } = {}) {
  try {
    return judgeShapes((p) => judge(p, platform), payload, { reads });
  } catch (e) {
    const denied = limitDenial("compat-policy-guard", e);
    if (denied) return denied;
    throw e; // the dispatcher refuses a protected guard that fails
  }
}

function judge(payload, platform) {
  const tool = payload?.tool_name;
  const input = payload?.tool_input ?? {};
  if (tool === "Write" || tool === "Edit" || tool === "NotebookEdit") {
    const p = input.file_path ?? input.notebook_path;
    if (typeof p !== "string" || p === "") return { block: false };
    return isProtected(p, payload, platform) ? deny : { block: false };
  }
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  if (typeof input.command !== "string") return { block: false };
  const raw = tool === "PowerShell" ? psStreams(input.command) : input.command;
  const cwd = payload?.cwd ?? process.env.HARNESS_PROJECT_DIR ?? process.cwd();
  let io;
  try {
    io = shellWriteTargets(raw, { bash: tool === "Bash" });
  } catch {
    return MENTION.test(raw.replace(/["'`^+\s\\]/g, "")) ? deny : { block: false }; // unparseable: fail closed
  }
  const g = io.globs ?? []; // unquoted paren groups (`@(a|b)`, `x(.)`): globs too
  // `.playdreams/var/cache/update/draft-*` cannot be a file of .playdreams itself.
  const deeper = (p) => !io.dirLost && inCache(p, cwd);
  const hit = (p) => !deeper(p) && hitsProtected(p, cwd, platform, io.dirLost, g);
  // A globbed target or suspect hits only where its literal prefix starts (globHits / globReaches);
  // a suspect's brace lists are expanded first (suspectHits).
  const suspectHit = (p) =>
    !deeper(p) && suspectHits(p, cwd, TREE_DIRS, { lost: io.dirLost, globs: g, literal: hit });
  if (io.targets.some(hit) || io.suspects.some(suspectHit)) return deny;
  // A tree copy (cp -r, robocopy, a merge) landing in a protected dir or pouring into the root.
  if ((io.trees ?? []).some((t) => treeHits(t, cwd, TREE_DIRS, io.dirLost, g))) return deny;
  // BACKSTOP, independent of the target parse: a command that names a protected file is allowed
  // only when the parse is CERTAIN (every verb known, every write target seen). Uncertainty denies.
  if (io.uncertain && MENTION.test(namedText(raw).replace(/["'`^+\s\\]/g, ""))) return deny;
  const inner = payload.unwrapped ? null : refusedForm((p) => judge(p, platform), payload);
  return inner ?? { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (d.block) writeDeny(d.reason);
  process.exit(0);
}
