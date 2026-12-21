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
 * THREAT MODEL. Same as codex-models-guard.mjs: a lexical check stops a COOPERATING agent, not a
 * determined one (a script file, a path built at runtime). The signing key in the owner's .env
 * remains readable by any local process; the signature check on every client is the real control
 * for remote copies, the owner's review of the release commit for the bundled one. No spawn, no fs.
 */
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { suspectHits } from "../scripts/lib/shell-brace-globs.mjs";
import { globHits, treeHits } from "../scripts/lib/shell-copy-targets.mjs";
import { shellWriteTargets } from "../scripts/lib/shell-write-targets.mjs";
import { normalisePath } from "./codex-models-guard.mjs";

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

const REASON = [
  "BLOCKED (compat-policy-guard): the signed tool-compat policy and .playdreams/compat-keys.json are",
  "  written only by the harness owner's compat CLI (OWNER-RUN: the `!` prefix or",
  "  their terminal) and the release step (version.mjs --bump). Reading them is fine.",
].join("\n");
const deny = { block: true, reason: REASON };

function isProtected(p, payload, platform) {
  const cwd = payload?.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const got = normalisePath(p, cwd, platform);
  const fold = (r) => (platform === "win32" ? r.toLowerCase() : r);
  // Any checkout's or worktree's copy is the same kind of owner state.
  return PROTECTED.some((r) => got.endsWith(`/${fold(r)}`));
}

export function decide(payload, { platform = process.platform } = {}) {
  const tool = payload?.tool_name;
  const input = payload?.tool_input ?? {};
  if (tool === "Write" || tool === "Edit" || tool === "NotebookEdit") {
    const p = input.file_path ?? input.notebook_path;
    if (typeof p !== "string" || p === "") return { block: false };
    return isProtected(p, payload, platform) ? deny : { block: false };
  }
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  const raw = input.command;
  if (typeof raw !== "string") return { block: false };
  const cwd = payload?.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  let io;
  try {
    io = shellWriteTargets(raw);
  } catch {
    return /compat-keys|tool-compat/i.test(raw) ? deny : { block: false }; // unparseable: fail closed
  }
  const g = io.globs ?? []; // unquoted paren groups (`@(a|b)`, `x(.)`): globs too
  const hit = (p) => hitsProtected(p, cwd, platform, io.dirLost, g);
  // A globbed target or suspect hits only where its literal prefix starts (globHits / globReaches);
  // a suspect's brace lists are expanded first (suspectHits).
  const suspectHit = (p) =>
    suspectHits(p, cwd, TREE_DIRS, { lost: io.dirLost, globs: g, literal: hit });
  if (io.targets.some(hit) || io.suspects.some(suspectHit)) return deny;
  // A tree copy (cp -r, robocopy, a merge) landing in a protected dir or pouring into the root.
  if ((io.trees ?? []).some((t) => treeHits(t, cwd, TREE_DIRS, io.dirLost, g))) return deny;
  // BACKSTOP, independent of the target parse: a command that names a protected file is allowed
  // only when the parse is CERTAIN (every verb known, every write target seen). Uncertainty denies.
  if (io.uncertain && MENTION.test(raw.replace(/["'`^+\s\\]/g, ""))) return deny;
  return { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (d.block) writeDeny(d.reason);
  process.exit(0);
}
