// self-unlock-guard — PreToolUse core (always-on in pretool-dispatch, PROTECTED; self-filters by tool
// name). The agent never unlocks its own gates (M5). Raising a feature's fix budget, skipping the
// template scan and clearing an open review rejection are the OWNER's: the Art Studio Settings page
// (Owner controls, page key) or the project's .env (PLAYDREAMS_FIX_BUDGET, PLAYDREAMS_TEMPLATE_SCAN),
// and, as an extra route, the `!` prefix or their own terminal (_workflow-detail.md):
//   ! node .playdreams/scripts/scope-state-cli.mjs set-fix-budget --feature <id> --n <n>
//   ! node .playdreams/scripts/scope-state-cli.mjs stamp-template-scan --status skipped-by-user
// It DENIES a Bash / PowerShell command that runs `set-fix-budget`, `stamp-template-scan` with
// `skipped-by-user`, or names the setFixBudget / clearRejection exports (inline node code), in any
// spelling with quotes, `+` and spaces squashed out; a shell write under var/state/review-rejections/
// (rm, a redirect, a copy: shell-write-targets), and a Write / Edit / MultiEdit / NotebookEdit there.
// Inert reader pipelines (grep, cat, a commit message) pass. The harness's own in-process callers
// (feature-dispatch-gate, review-findings, the Studio's owner routes) are not tool calls.
//
// THE OWNER'S .env (owner request 2026-12-17): the project's `.env` / `.env.local` now carry owner
// settings that RAISE (spend limits, the fix budget, the template-scan skip: lib/owner-env.mjs), so
// the agent may not write them either: a Write / Edit / MultiEdit / NotebookEdit of a file named
// `.env` or `.env.local` (any directory, Win32 spellings included), or a shell command whose write
// target is one, is denied with ENV_REASON. `.env.example` and other templates pass. The owner edits
// the file in their editor, on the Studio Keys page, or runs the write with the `!` prefix.
// THIS IS A GUARDRAIL, NOT A TRUST BOUNDARY (as budget-guard.mjs says of its own case).
import { basename, isAbsolute, resolve } from "node:path";
import { isInert } from "../scripts/lib/approval-entry-guard.mjs";
import { shellWriteTargets } from "../scripts/lib/shell-write-targets.mjs";
import { guardErrorReason } from "./hook-io.mjs";

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const SHELLS = new Set(["Bash", "PowerShell"]);
const SQUASH = /["'`^+\s\\]/g;
const REJECTIONS = /(?:^|\/)var\/state\/review-rejections(?:\/|$)/i;
const UNLOCK = /set-?fix-?budget|clear-?rejection|stamp-?template-?scan.*skipped-?by-?user/i;
// `.env` / `.env.local`, judged as Win32 opens them (a trailing dot or space, an NTFS stream).
const OWNER_ENV = /^\.env(?:\.local)?$/i;

export const REASON =
  "BLOCKED (self-unlock-guard): raising a fix budget, skipping the template scan and clearing a " +
  "review rejection are the USER's decisions, never the agent's. STOP and ask the user. They can do " +
  "it in Art Studio Settings > Owner controls, or in the project's .env (PLAYDREAMS_FIX_BUDGET=<n>, " +
  "PLAYDREAMS_TEMPLATE_SCAN=skip); or run the override themselves with the `!` prefix " +
  "(.playdreams/agent-extensions/_workflow-detail.md lists the commands). A tool may only LOWER a " +
  "fix budget (studio_settings_set).";
export const ENV_REASON =
  "BLOCKED (self-unlock-guard): the project's .env / .env.local hold the owner's settings (keys, " +
  "spend limits, the fix budget), so the agent never writes them. Ask the user to change it: in " +
  "Art Studio Settings, on the Studio Keys page, or in their own editor. To override this block, " +
  "the user runs the write themselves with the `!` prefix. .env.example stays writable.";

const slash = (p) => String(p).replaceAll("\\", "/");
const underRejections = (p, cwd) =>
  typeof p === "string" && REJECTIONS.test(slash(isAbsolute(p) ? p : resolve(cwd, p)));

/** True when `p` names the owner's `.env` or `.env.local` (never a template like .env.example). */
export function isOwnerEnvPath(p) {
  if (typeof p !== "string" || !p) return false;
  const raw = basename(slash(p).replace(/\/+$/, ""));
  const colon = raw.indexOf(":");
  const name = (colon > 0 ? raw.slice(0, colon) : raw).replace(/[. ]+$/, "");
  return OWNER_ENV.test(name) || OWNER_ENV.test(raw);
}

function shellDecision(cmd, tool, cwd) {
  const flat = cmd.replace(SQUASH, "");
  const unlock = UNLOCK.test(flat);
  const rej = /review-?rejections/i.test(flat);
  const env = /\.env\b/i.test(cmd);
  // Cheap pre-check: nothing to judge unless the command names an unlock, the rejections dir or a .env.
  if (!unlock && !rej && !env) return { block: false };
  if (isInert(cmd, { bash: tool === "Bash" })) return { block: false };
  if (unlock) return { block: true, reason: REASON };
  let io;
  try {
    io = shellWriteTargets(cmd);
  } catch {
    io = { targets: [], suspects: [], uncertain: true };
  }
  const all = [...io.targets, ...io.suspects];
  // .env: the PROVEN write targets only (a redirect, cp/mv, tee, Set-Content, writeFileSync('.env')).
  // A suspect is any string an interpreter one-liner names; denying those blocked harmless code that
  // merely mentions the name. Narrow by design; block-secret-reads still guards every read.
  if (env && io.targets.some(isOwnerEnvPath)) return { block: true, reason: ENV_REASON };
  if (!rej) return { block: false };
  const hit = (p) => underRejections(p, cwd) || (io.dirLost && /review-rejections/i.test(p));
  if (all.some(hit) || io.uncertain) return { block: true, reason: REASON };
  return { block: false };
}

export function decide(payload) {
  try {
    const tool = payload?.tool_name ?? "";
    const ti = payload?.tool_input ?? {};
    const cwd = payload?.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
    if (WRITE_TOOLS.has(tool)) {
      const p = ti.file_path ?? ti.notebook_path;
      if (isOwnerEnvPath(p)) return { block: true, reason: ENV_REASON };
      return underRejections(p, cwd) ? { block: true, reason: REASON } : { block: false };
    }
    if (!SHELLS.has(tool) || typeof ti.command !== "string") return { block: false };
    return shellDecision(ti.command, tool, cwd);
  } catch {
    return { block: true, reason: guardErrorReason("self-unlock-guard") };
  }
}
