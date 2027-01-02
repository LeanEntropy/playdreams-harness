// self-unlock-guard — PreToolUse core (always-on in pretool-dispatch, PROTECTED; self-filters by tool
// name). The agent never unlocks its own gates (M5). Raising a feature's fix budget, skipping the
// template scan and clearing an open review rejection are the OWNER's: the Art Studio Settings page
// (Owner controls, page key) or the project's .env (PLAYDREAMS_FIX_BUDGET, PLAYDREAMS_TEMPLATE_SCAN),
// and, as an extra route, the `!` prefix or their own terminal (_workflow-detail.md):
//   ! node .playdreams/scripts/scope-state-cli.mjs set-fix-budget --feature <id> --n <n>
//   ! node .playdreams/scripts/scope-state-cli.mjs stamp-template-scan --status skipped-by-user
// Closing a feature or the project without proof is theirs too, only by the `!` prefix:
//   ! node .playdreams/scripts/scope-state.mjs set-feature --status done --unverified "<reason>"
// It DENIES a Bash / PowerShell command that runs `set-fix-budget`, `stamp-template-scan` with
// `skipped-by-user`, closes with `--unverified`, or calls the setFixBudget / clearRejection /
// recordUnverified exports (inline node code). Only what a command runs counts (lib/shell-runs.mjs):
// a search, a file name, printed text or a note with the same word passes. And a shell write under var/state/review-rejections/
// (rm, a redirect, a copy: shell-write-targets), and a Write / Edit / MultiEdit / NotebookEdit there.
// Inert reader pipelines (grep, cat, a commit message) pass. The harness's own in-process callers
// (feature-dispatch-gate, review-findings, the Studio's owner routes) are not tool calls.
//
// Letting a build go on with a password or key inside it is theirs as well (scripts/secret-in-build.mjs):
// the command and a write to the file that keeps their answer are denied with SECRET_REASON.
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
import { judgeShapes } from "../scripts/lib/harmless-shapes.mjs";
import { onlyReads } from "../scripts/lib/only-reads-ps.mjs";
import { shellWriteTargets } from "../scripts/lib/shell-write-targets.mjs";
import { guardErrorReason } from "./hook-io.mjs";
import { harnessFilesRefusal } from "./lib/harness-files.mjs";
import { inlineCode, runsScript } from "./lib/shell-runs.mjs";

// It also refuses any change, copy, unpack or download over the harness's own scripts and checks
// (lib/harness-files.mjs).
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const SHELLS = new Set(["Bash", "PowerShell"]);
const SQUASH = /["'`^+\s\\]/g;
const REJECTIONS = /(?:^|\/)var\/state\/review-rejections(?:\/|$)/i;
const SECRETS_OK = /(?:^|\/)var\/(?:state|release)\/secrets-in-builds\.json$/i;
const UNLOCK = /set-?fix-?budget|clear-?rejection|stamp-?template-?scan.*skipped-?by-?user/i;
const UNVERIFIED = /(?:scope-?state|set-?feature|set-?stage).*--unverified|record-?unverified/i;
// The same names, where they are what the command runs, not a word it searches for or prints.
const SCRIPT = /\.[cm]?js$|(?:^|[\\/])scope-?state(?:-cli)?$/i;
const CALLS = /(?:setfixbudget|clearrejection|recordunverified\w*)[\])]*\(/i;
const has = (args, re) => args.some((v) => re.test(v));
const unlocks = (args) =>
  has(args, /^set-fix-budget$/i) ||
  (has(args, /^stamp-template-scan$/i) && has(args, /^(?:--status=)?skipped-by-user$/i));
const unproven = (args) =>
  has(args, /^record-unverified$/i) ||
  (has(args, /^set-(?:feature|stage)$/i) && has(args, /^--unverified(?:=|$)/i));
/** Inline code that calls one of the functions, or starts a program with one of the names. */
const callsIn = (command, tool, re) =>
  inlineCode(command, tool).some((code) => {
    const flat = code.replace(SQUASH, "");
    return re.test(flat) && (CALLS.test(flat) || /exec|spawn/i.test(flat));
  });
// `.env` / `.env.local`, judged as Win32 opens them (a trailing dot or space, an NTFS stream).
const OWNER_ENV = /^\.env(?:\.local)?$/i;

export const REASON =
  "BLOCKED (self-unlock-guard): raising a fix budget, skipping the template scan and clearing a " +
  "review rejection are the USER's decisions, never the agent's. STOP and ask the user. They can do " +
  "it in Art Studio Settings > Owner controls, or in the project's .env (PLAYDREAMS_FIX_BUDGET=<n>, " +
  "PLAYDREAMS_TEMPLATE_SCAN=skip); or run the override themselves with the `!` prefix " +
  "(.playdreams/agent-extensions/_workflow-detail.md lists the commands). A tool may only LOWER a " +
  "fix budget (studio_settings_set).";
export const SECRET_REASON =
  "BLOCKED (self-unlock-guard): letting a build go on with a password or key inside it is the USER's " +
  "decision, never the agent's. STOP, show the user the message that stopped the build, and let them " +
  "type its line themselves with the `!` prefix.";
const unverifiedReason = (flat) => {
  if (/secret-?in-?build/i.test(flat)) return SECRET_REASON;
  if (/newer-?pack/i.test(flat)) {
    return (
      "BLOCKED (self-unlock-guard): releasing a build whose pack could not be checked is the USER's " +
      "decision, never the agent's. STOP and ask the user. To allow this one build they type: " +
      '! node .playdreams/scripts/newer-pack-allow.mjs record-unverified --artifact "<file>" --reason "<reason>"'
    );
  }
  const verb = /set-?stage/i.test(flat) ? "set-stage --to done" : "set-feature --status done";
  return (
    "BLOCKED (self-unlock-guard): closing without proof is the USER's decision, never the agent's. Run " +
    "the checks the command names, or STOP and ask the user. To close it unverified they type, in " +
    `their own words: ! node .playdreams/scripts/scope-state.mjs ${verb} --unverified "<reason>"`
  );
};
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
  const runs = (re, args) =>
    re.test(flat) && (runsScript(cmd, tool, SCRIPT, args) || callsIn(cmd, tool, re));
  const unlock = runs(UNLOCK, unlocks);
  const unverified = runs(UNVERIFIED, unproven);
  const rej = /review-?rejections/i.test(flat);
  const env = /\.env\b/i.test(cmd);
  // Cheap pre-check: nothing to judge unless the command names an unlock, the rejections dir or a .env.
  const ok = /secrets-in-builds/i.test(cmd);
  if (!unlock && !unverified && !rej && !env && !ok) return { block: false };
  if (isInert(cmd, { bash: tool === "Bash" })) return { block: false };
  if (unlock) return { block: true, reason: REASON };
  if (unverified) return { block: true, reason: unverifiedReason(flat) };
  let io;
  try {
    io = shellWriteTargets(cmd);
  } catch {
    // Unreadable: the names in it decide.
    return { block: true, reason: rej ? REASON : ENV_REASON };
  }
  const all = [...io.targets, ...io.suspects];
  // .env: the PROVEN write targets only (a redirect, cp/mv, tee, Set-Content, writeFileSync('.env')).
  // A suspect is any string an interpreter one-liner names; denying those blocked harmless code that
  // merely mentions the name. Narrow by design; block-secret-reads still guards every read.
  if (env && io.targets.some(isOwnerEnvPath)) return { block: true, reason: ENV_REASON };
  if (ok && all.some((p) => SECRETS_OK.test(slash(p))))
    return { block: true, reason: SECRET_REASON };
  if (!rej) return { block: false };
  const hit = (p) => underRejections(p, cwd) || (io.dirLost && /review-rejections/i.test(p));
  const reads = () => onlyReads(cmd, { ps: tool === "PowerShell", cwd });
  if (all.some(hit) || (io.uncertain && !reads())) return { block: true, reason: REASON };
  return { block: false };
}

/** The verdict; a refusal is lifted for a command that only mentions a name (harmless-shapes.mjs). */
export function decide(payload) {
  try {
    const cwd = payload?.cwd || process.env.HARNESS_PROJECT_DIR || process.cwd();
    const over = harnessFilesRefusal({ ...payload, cwd });
    if (over) return { block: true, reason: over };
  } catch {
    return { block: true, reason: guardErrorReason("self-unlock-guard") };
  }
  return judgeShapes(judge, payload);
}

function judge(payload) {
  try {
    const tool = payload?.tool_name ?? "";
    const ti = payload?.tool_input ?? {};
    const cwd = payload?.cwd || process.env.HARNESS_PROJECT_DIR || process.cwd();
    if (WRITE_TOOLS.has(tool)) {
      const p = ti.file_path ?? ti.notebook_path;
      if (isOwnerEnvPath(p)) return { block: true, reason: ENV_REASON };
      if (typeof p === "string" && SECRETS_OK.test(slash(p)))
        return { block: true, reason: SECRET_REASON };
      return underRejections(p, cwd) ? { block: true, reason: REASON } : { block: false };
    }
    if (!SHELLS.has(tool) || typeof ti.command !== "string") return { block: false };
    return shellDecision(ti.command, tool, cwd);
  } catch {
    return { block: true, reason: guardErrorReason("self-unlock-guard") };
  }
}
