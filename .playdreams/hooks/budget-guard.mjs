// budget-guard — PreToolUse core (always-on in pretool-dispatch; self-filters by tool name). An agent
// may LOWER an existing budget. Only the human can set the first budget, raise a limit or turn it
// off through Studio Settings, an approval card, chat or their own editor. The guard DENIES:
//   - Write / Edit / MultiEdit of .playdreams/config.json whose result loosens any costLedger limit,
//     a model's monthly cap in perModelMonthlyUsd included (computed: the file after the edit,
//     parsed, compared limit by limit; budget-settings.mjs);
//   - a Bash / PowerShell command whose WRITE TARGET is config.json (shell-write-targets: redirects,
//     sed -i, cp/mv, tee, interpreter one-liners, git checkout/restore/...), or which hands it to a
//     command whose writes cannot be seen while carrying a write-capable construct: it cannot be
//     proven to leave costLedger alone. Reads pass, and so does a write elsewhere that merely
//     MENTIONS config.json (a sed script, a grep pattern, a heredoc body);
//   - any tool write to the budget request store or audit log or the spend approvals
//     (spend-approvals.json), a shell `budget.mjs apply`, and a shell command carrying the
//     `approve | decline | delete budget` or `approve spend` phrase (a nested session typing it);
//   - a shell `budget.mjs` that sets or unsets CLAUDECODE / CLAUDE_PID / CLAUDE_CODE_* / PD_ART_ACTOR
//     (forged provenance), and any shell launch of `claude` while a budget request is pending;
//   - a shell command that executes or imports the chat approval's entrypoints: hooks/prompt-record.mjs
//     (fed a forged UserPromptSubmit payload it applied the request as the human) or
//     budget-requests.mjs (applyRequest), in any spelling, glob, symlink or copy
//     (lib/approval-entry-guard.mjs).
// THIS IS A GUARDRAIL, NOT A TRUST BOUNDARY (as art-bypass-gate.mjs says of its own case): a path or
// script assembled at runtime slips past it. Never spawns. Internal errors deny the action.
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { AUDIT_FILE, REQUESTS_FILE } from "../scripts/budget-requests.mjs";
import { raisedKeys } from "../scripts/budget-settings.mjs";
import { approvalEntryHit, isInert } from "../scripts/lib/approval-entry-guard.mjs";
import { findsIn } from "../scripts/lib/found-writes.mjs";
import { limitDenial } from "../scripts/lib/guard-limits.mjs";
import { judgeShapes } from "../scripts/lib/harmless-shapes.mjs";
import { interpreterScripts, writeCapable } from "../scripts/lib/interpreter-write-targets.mjs";
import { onlyReads } from "../scripts/lib/only-reads-ps.mjs";
import { suspectHits } from "../scripts/lib/shell-brace-globs.mjs";
import { globHits, treeHits } from "../scripts/lib/shell-copy-targets.mjs";
import { psStreams } from "../scripts/lib/shell-lex.mjs";
import { inCache, namedText } from "../scripts/lib/shell-plain-form.mjs";
import { refusedForm } from "../scripts/lib/shell-unwrap.mjs";
import { shellWriteTargets } from "../scripts/lib/shell-write-targets.mjs";
import { SPEND_FILE } from "../scripts/spend-approvals.mjs";
import { storeRoot } from "../scripts/sprite-studio-paths.mjs";
import { guardErrorReason } from "./hook-io.mjs";

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);
const SHELLS = new Set(["Bash", "PowerShell"]);
// Every refusal opens with one plain line: what was blocked, why, and the step that is the user's own.
// The lines after it tell the agent what to do instead.
const FLOW =
  '\nAgent: ask instead with `node .playdreams/scripts/budget.mjs request --<key> <usd|off> --reason "<why>"` ' +
  "(keys: requireApprovalAboveUsd, perRunUsd, perDayUsd, monthlyBudgetUsd; a model's monthly cap: " +
  "`--model <model id>=<usd>`), then ask the human to " +
  "approve it — the card in the studio, or Terminal code in Settings then `approve <code>` in this chat.";
export const RAISE_REASON = (keys) =>
  `BLOCKED (budget-guard): this changes ${keys.join(", ")} in costLedger (.playdreams/config.json), and ` +
  "only the user can set the first budget, raise a limit or turn it off: in Art Studio Settings (Spend " +
  "limits), in the project's .env (e.g. SPRITE_STUDIO_MAX_USD_PER_DAY) or in their own editor." +
  FLOW;
export const SHELL_REASON =
  "BLOCKED (budget-guard): this command may write .playdreams/config.json, which holds the spend limits, " +
  "so the user makes the change in Art Studio Settings or edits the file in their own editor." +
  "\nAgent: the Edit tool may change the file when no limit goes up." +
  FLOW;
export const STORE_REASON =
  "BLOCKED (budget-guard): this writes the record of budget requests, which only the user decides: on " +
  `the request's card in the studio or in Art Studio Settings.${FLOW}`;
export const APPLY_REASON =
  "BLOCKED (budget-guard): applying a budget request is the user's decision: they click Approve on its " +
  "studio card, or click Terminal code there and type `approve <code>` in this chat." +
  "\nAgent: never run budget.mjs apply, the code that records approvals, or the approval phrase; tell " +
  "the user the request id. Reading, listing and comparing those files is fine in a command of its own.";
export const SPEND_REASON =
  "BLOCKED (budget-guard): approving a generation's spend is the user's decision: they type " +
  "`approve spend <id>` in this chat or click Approve on its studio card." +
  "\nAgent: never type the phrase; tell the user the id and the quote, then retry with it.";
export const ENV_REASON =
  "BLOCKED (budget-guard): this changes who a budget request appears to come from, which nothing may " +
  "override; the user can change the limits directly in Art Studio Settings." +
  "\nAgent: run budget.mjs without setting or unsetting CLAUDECODE, CLAUDE_PID, CLAUDE_CODE_* or " +
  "PD_ART_ACTOR (env -u, unset, export, a VAR= prefix).";
export const NESTED_REASON =
  "BLOCKED (budget-guard): no other Claude session may start while a budget request is waiting, since its " +
  "prompt would not be the user's words; the user first decides the request, on its studio card, in " +
  "Settings or by typing in this chat.";
// BEST-EFFORT ONLY: these two spelling checks are bypassable (globs, wrappers, xargs, sh -c, a
// script that launches it). Nothing relies on them: a terminal decision needs the confirm code only
// the human saw (budget-confirm.mjs), and "asked by" is a label. They just trim the obvious tries.
const ID_ENV_RE =
  /\b(?:CLAUDECODE|CLAUDE_PID|CLAUDE_CODE_\w*|PD_ART_ACTOR)\b|\benv\b[^;&|\n]*\s-(?:[a-z]*[iu]\b|-unset\b|-ignore-environment\b)|\bunset\b|Remove-Item\s+(?:-Path\s+)?env:|SetEnvironmentVariable/i;
const LAUNCH_RE =
  /(?:^|[;&|({\n]|\$\(|`)\s*(?:\w+=\S*\s+)*(?:(?:env|exec|command|nohup|start|time|timeout\s+\S+|&)\s+)*(?:[^\s;&|]*[\\/])?claude(?:\.exe|\.cmd|\.ps1)?(?=[\s"')]|$)|@anthropic-ai[\\/]claude-code/i;
function pendingBudget(cwd) {
  return (readText(resolve(storeRoot(cwd), REQUESTS_FILE)) ?? "").includes('"pending"');
}
const norm = (p, cwd) => (isAbsolute(p) ? p : resolve(cwd, p)).replaceAll("\\", "/").toLowerCase();
const namesConfig = (p, cwd) => norm(p, cwd).endsWith("/.playdreams/config.json");
/**
 * config.json itself, or a glob whose literal prefix starts at the root, an ancestor of it, in
 * .playdreams, or cannot be resolved (globHits: fail closed, never matched). `dist/*.js` does not.
 */
function isConfig(p, cwd, lost = false, globs = []) {
  if (typeof p !== "string") return false;
  if (namesConfig(p, cwd)) return true;
  return globHits(p, cwd, [".playdreams"], lost, globs);
}
const STORE_RE = new RegExp(
  `(?:${REQUESTS_FILE}|${AUDIT_FILE}|budget\\.lock|${SPEND_FILE})`.replace(/\./g, "\\."),
  "i",
);
const isStore = (p) => typeof p === "string" && STORE_RE.test(p.replaceAll("\\", "/"));
// A mention of the file itself (not jest.config.json / my-config.json).
const MENTIONS_CONFIG = /(?:^|[^A-Za-z0-9_.-])config\.json\b/i;
const SQUASH = /["'`^+\s\\]/g;
const CODE_RUNNER =
  /\$\(|`|<\(|>\(|(?:^|[\s;|&({])(?:eval|iex|invoke-expression|invoke-command|icm|source)\s|\b(?:bash|sh|zsh|dash|ksh|pwsh|powershell|cmd)(?:\.exe)?\s[^|;&\n]*(?:-c\b|-command\b|-enc|\/c\b)/i;
/** A command carrying code that can write: a write-capable inline script or a shell string. */
export const carriesCode = (cmd) =>
  CODE_RUNNER.test(cmd) || interpreterScripts(cmd).some(writeCapable);

function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
const ledgerOf = (text) => {
  try {
    const c = JSON.parse(text);
    return c?.costLedger && typeof c.costLedger === "object" ? c.costLedger : {};
  } catch {
    return undefined;
  }
};

/** `find .playdreams -type f -exec sed -i …`, `grep -rl perDayUsd . | xargs sed -i …`: is the file one of
 * those found and changed? A grep lists it when its text is in it. */
function foundConfig(cmd, cwd) {
  const holds = (text) => {
    if (TOUCHES_LIMITS.test(text)) return true;
    const now = readText(resolve(cwd, ".playdreams/config.json")) ?? "";
    try {
      return new RegExp(text, "i").test(now);
    } catch {
      return now.includes(text);
    }
  };
  return findsIn(cmd, cwd, "", ["config.json"], holds);
}

function applyEdits(text, edits) {
  let t = text;
  for (const e of edits) {
    if (typeof e?.old_string !== "string" || typeof e?.new_string !== "string") return null;
    if (!t.includes(e.old_string)) return null;
    t = e.replace_all
      ? t.split(e.old_string).join(e.new_string)
      : t.replace(e.old_string, () => e.new_string);
  }
  return t;
}

const TOUCHES_LIMITS =
  /costLedger|requireApprovalAboveUsd|perRunUsd|perDayUsd|monthlyBudgetUsd|perModelMonthlyUsd/;

/** The config write's verdict: the raised keys, or [] when it loosens nothing. */
export function raisedByWrite(tool, ti, cwd) {
  const file = isAbsolute(ti.file_path) ? ti.file_path : resolve(cwd, ti.file_path);
  const before = readText(file);
  let after;
  if (tool === "Write") after = typeof ti.content === "string" ? ti.content : null;
  else {
    const edits = tool === "MultiEdit" ? ti.edits : [ti];
    after = before === null ? null : applyEdits(before, Array.isArray(edits) ? edits : []);
  }
  const prev = before === null ? {} : ledgerOf(before);
  const next = after === null ? undefined : ledgerOf(after);
  // An edit we cannot compute (no match, unparseable result) is denied only when it touches a limit.
  if (next === undefined || prev === undefined) {
    const text = JSON.stringify(ti);
    return TOUCHES_LIMITS.test(text) ? ["costLedger"] : [];
  }
  return raisedKeys(prev, next);
}

/** The verdict; a refusal is lifted for a command that only mentions a name (harmless-shapes.mjs) or
 * only reads (only-reads.mjs), but never one that is `held`. */
const held = (d) => /^(?:env|nested|spend)$/.test(d.code);
export const decide = (payload) => judgeShapes(judge, payload, { reads: onlyReads, held });

function judge(payload) {
  try {
    const tool = payload?.tool_name ?? "";
    const ti = payload?.tool_input ?? {};
    const cwd = payload?.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
    if (WRITE_TOOLS.has(tool)) {
      if (isStore(ti.file_path)) return { block: true, reason: STORE_REASON, code: "store" };
      if (!isConfig(ti.file_path, cwd)) return { block: false };
      const keys = raisedByWrite(tool, ti, cwd);
      return keys.length
        ? { block: true, reason: RAISE_REASON(keys), code: "raise" }
        : { block: false };
    }
    if (!SHELLS.has(tool) || typeof ti.command !== "string") return { block: false };
    const cmd = tool === "PowerShell" ? psStreams(ti.command) : ti.command;
    const dialect = { bash: tool === "Bash" }; // the Bash tool runs bash: `\"` is an escape there
    // The phrases, on the command and with quotes/spaces squashed (`"approve sp""end …"`). A
    // pipeline of inert readers (grep, a commit message) types nothing into a session (M3); a nested
    // session fed the phrase another way cannot mint either (prompt-record.mjs nestedSession, H3).
    const flat = cmd.replace(SQUASH, "");
    if (!isInert(cmd, dialect)) {
      if (
        /(?:approve|decline|delete)\s+budget\b/i.test(cmd) ||
        /(?:approve|decline|delete)budget/i.test(flat) ||
        /budget\.mjs["']?\s+apply\b/i.test(cmd) ||
        /budget\.mjsapply/i.test(flat)
      )
        return { block: true, reason: APPLY_REASON, code: "apply" };
      if (/approve\s+spend\b/i.test(cmd) || /approvespend/i.test(flat))
        return { block: true, reason: SPEND_REASON, code: "spend" };
    }
    // budget.mjs with the identity variables set or unset: provenance (who asked / filed) is the
    // harness's to stamp, never the command's.
    if (/budget\.mjs/i.test(flat) && !isInert(cmd, dialect) && ID_ENV_RE.test(cmd))
      return { block: true, reason: ENV_REASON, code: "env" };
    // A nested Claude session while a request waits: its prompt is the agent's text, not the human's.
    if (LAUNCH_RE.test(cmd) && pendingBudget(cwd))
      return { block: true, reason: NESTED_REASON, code: "nested" };
    if (approvalEntryHit(cmd, cwd, dialect))
      return { block: true, reason: APPLY_REASON, code: "apply" };
    // Judged on WRITE TARGETS (and suspects: operands of a command whose writes cannot be seen).
    // BACKSTOP: a command that mentions the file is allowed only when the parse is CERTAIN.
    let io;
    try {
      io = shellWriteTargets(cmd, dialect);
    } catch {
      // Unreadable: any mention of a file guarded here is refused.
      if (STORE_RE.test(cmd) || /config\.json|\.playdreams/i.test(flat))
        return { block: true, reason: SHELL_REASON, code: "shell-config" };
      io = { targets: [], suspects: [], uncertain: true };
    }
    for (const { command, dir } of io.encoded ?? []) {
      const child = judge({
        tool_name: "PowerShell",
        tool_input: { command },
        cwd: resolve(cwd, dir || "."),
      });
      if (child.block) return child;
    }
    const judged = (hit) => io.targets.some(hit) || io.suspects.some(hit);
    if (judged(isStore) || (io.uncertain && STORE_RE.test(namedText(cmd))))
      return { block: true, reason: STORE_REASON, code: "store" };
    // Targets come re-anchored through each cd; when that tracking was lost, any config.json counts.
    const g = io.globs ?? []; // unquoted paren groups (`@(a|b)`, `x(.)`): globs too
    const literalHit = (p) =>
      namesConfig(p, cwd) || (io.dirLost && /(?:^|[\\/])config\.json$/i.test(p));
    // `.playdreams/var/cache/update/draft-*` cannot be a file of .playdreams itself.
    const deeper = (p) => !io.dirLost && inCache(p, cwd);
    const configHit = (p) =>
      literalHit(p) || (!deeper(p) && globHits(p, cwd, [".playdreams"], io.dirLost, g));
    // A tree copy (cp -r, robocopy, a merge) landing in the project's .playdreams or the root.
    const treeHit = (t) => treeHits(t, cwd, [".playdreams"], io.dirLost, g);
    // A globbed target hits where its literal prefix starts (isConfig, globHits); a globbed suspect
    // only where that prefix can reach .playdreams (globReaches).
    // A suspect holding whitespace is argument TEXT (a note, a message), not a path (M3).
    const word = (p) => !/\s/.test(p);
    // A brace list is expanded first, as the shell does; each word it yields is judged on its own.
    const literalSuspect = (p) => word(p) && literalHit(p);
    const suspectHit = (p) =>
      io.quoted?.has(p)
        ? literalSuspect(p)
        : !deeper(p) &&
          suspectHits(p, cwd, [".playdreams"], {
            lost: io.dirLost,
            globs: g,
            literal: literalSuspect,
          });
    const mentions = (p) => MENTIONS_CONFIG.test(p) || MENTIONS_CONFIG.test(p.replace(SQUASH, ""));
    // The uncertain backstop reads the whole command only when it carries code that can write (an
    // inline script, eval, `sh -c`, `pwsh -Command`); else just its whitespace-free suspects.
    const backstop =
      io.limited || carriesCode(cmd)
        ? mentions(namedText(cmd))
        : [...io.targets, ...io.suspects].some((p) => word(p) && mentions(p));
    if (
      io.targets.some(configHit) ||
      io.suspects.some(suspectHit) ||
      (io.trees ?? []).some(treeHit) ||
      (io.uncertain && backstop) ||
      foundConfig(cmd, cwd)
    )
      return { block: true, reason: SHELL_REASON, code: "shell-config" };
    return (payload.unwrapped ? null : refusedForm(judge, payload)) ?? { block: false };
  } catch (e) {
    const failed = { block: true, reason: guardErrorReason("budget-guard"), code: "error" };
    return limitDenial("budget-guard", e) ?? failed;
  }
}
