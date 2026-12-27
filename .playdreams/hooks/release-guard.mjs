// release-guard — PreToolUse core (always-on in pretool-dispatch; self-filters by tool name), the
// release twin of budget-guard. A store upload runs only on an approval the PERSON typed
// (`approve release rel_<id>`, minted by hooks/prompt-record.mjs). It DENIES:
//   - Write / Edit / MultiEdit / NotebookEdit of anything under .playdreams/var/release/ (manifests,
//     publish ledger, snapshots: the release tool single-writes them), the approval store, the mint
//     key, or the owner-prompt record the approval is checked against;
//   - a Bash / PowerShell command whose WRITE TARGET is one of those (shell-write-targets), or which
//     cannot be shown to leave them alone while mentioning them, and any command naming the mint key;
//   - a Read / Grep of the mint key;
//   - a shell command or SendMessage carrying the approval phrase (a nested session typing it);
//   - a shell command that executes or imports the prompt recorder or an approval-minting module
//     (lib/approval-entry-guard.mjs: any spelling, glob, `node -e` / `--import`, symlink or copy):
//     piping a forged UserPromptSubmit payload into hooks/prompt-record.mjs minted a valid approval;
//   - a shell command that sets any variable the CI approval reads (lib/release-gate.mjs
//     CI_APPROVAL_VARS: `X=`, export/set/env prefixes, `$env:X=`, Set-Item/New-Item Env:,
//     [Environment]::SetEnvironmentVariable, process.env — judged on the command with quotes and
//     `+` squashed out; only a `$X` / `${X}` read passes), and a Write/Edit of a dotenv file
//     naming one (fastlane loads fastlane/.env into the lane's ENV);
//   - every `gh workflow run` (any options, any workflow), `gh run rerun`, and any call naming the
//     dispatches / rerun / pending_deployments APIs: in CI a reviewer's click is the approval.
// Running the release tool itself (`node store-deploy.mjs upload …`) passes: its writes are not
// visible in the command, and they are the sanctioned ones.
// THIS IS A GUARDRAIL, NOT A TRUST BOUNDARY (as budget-guard.mjs says of its own case): a path or
// script assembled at runtime slips past it. Never spawns. Internal errors deny the action.
import { basename, isAbsolute, resolve } from "node:path";
import { approvalEntryHit, isInert } from "../scripts/lib/approval-entry-guard.mjs";
import { limitDenial } from "../scripts/lib/guard-limits.mjs";
import { judgeShapes } from "../scripts/lib/harmless-shapes.mjs";
import { onlyReads } from "../scripts/lib/only-reads-ps.mjs";
import { treeHits } from "../scripts/lib/shell-copy-targets.mjs";
import { psStreams } from "../scripts/lib/shell-lex.mjs";
import { namedText } from "../scripts/lib/shell-plain-form.mjs";
import { refusedForm } from "../scripts/lib/shell-unwrap.mjs";
import { shellWriteTargets } from "../scripts/lib/shell-write-targets.mjs";
import { guardErrorReason } from "./hook-io.mjs";

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const READ_TOOLS = new Set(["Read", "Grep"]);
const SHELLS = new Set(["Bash", "PowerShell"]);
const PROTECTED =
  /(?:^|\/)\.playdreams\/var\/release(?:\/|$)|release-approvals\.jsonl|release-claims|release-mint\.key|owner-prompts\.jsonl/i;
const MINT_KEY = /release-mint\.key/i;
export const PHRASE_RE = /approve\s+release\s+rel_/i;
const SQUASH = /["'`^+\s\\]/g;
// = lib/release-gate.mjs CI_APPROVAL_VARS (kept literal: this core loads on every tool call).
const CI_VARS =
  "GITHUB_ACTIONS|GITHUB_EVENT_NAME|GITHUB_RUN_ID|GITHUB_RUN_ATTEMPT|GITHUB_ACTOR|PLAYDREAMS_RELEASE_ENVIRONMENT";
const CI_NAME = new RegExp(`(\\$\\{?)?(?:${CI_VARS})(?![A-Za-z0-9_])`, "gi");
const CI_MENTION = new RegExp(`(?:^|[^A-Za-z0-9_])(?:${CI_VARS})(?![A-Za-z0-9_])`, "i");
const GH_DISPATCH =
  /\bgh(?:\.exe)?\b[^\n;&|]*?\b(?:workflow\b[^\n;&|]*\brun|run\b[^\n;&|]*\brerun)\b/i;
const CI_API = /\/dispatches\b|\/rerun|pending_deployments|createworkflowdispatch/i;
const DOTENV = /^\.env(?:\.|$)|\.env$/i;

/** Sets a CI-approval variable: every mention but a plain `$X` / `${X}` read. */
export function ciForge(cmd) {
  // Twice: with spaces kept (a squash glues `X dev` into `Xdev`) and fully squashed (`'X' + 'Y'`).
  for (const s of [String(cmd).replace(/["'`^+\\]/g, ""), String(cmd).replace(SQUASH, "")])
    for (const m of s.matchAll(CI_NAME))
      if (!m[1] || /^(?::?=(?!=)|\+=|\[)/.test(s.slice(m.index + m[0].length))) return true;
  return false;
}
const ciDispatchCall = (cmd) => GH_DISPATCH.test(cmd) || CI_API.test(cmd.replace(SQUASH, ""));

// Every refusal opens with one plain line: what was blocked, why, and the step that is the user's own.
const FLOW =
  "\nAgent: run the release tool (`node .playdreams/scripts/store-deploy.mjs upload …`); it writes the " +
  "manifest and prints the id to give the user.";
export const WRITE_REASON =
  "BLOCKED (release-guard): this may write the release records, which only the release tool writes, and " +
  `there is no override; the user approves a release by typing \`approve release <id>\` in this chat.${FLOW}`;
export const KEY_REASON =
  "BLOCKED (release-guard): this names the release approval key, which only the release tool reads, and " +
  `there is no override; the user approves a release by typing \`approve release <id>\` in this chat.${FLOW}`;
export const CI_REASON =
  "BLOCKED (release-guard): this sets a variable, or starts, re-runs or approves a GitHub workflow, that " +
  "can count as the user's approval of a release; the user starts the workflow themselves on GitHub, or " +
  "types `approve release <id>` in this chat." +
  "\nVariables: GITHUB_ACTIONS, GITHUB_EVENT_NAME, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_ACTOR, " +
  "PLAYDREAMS_RELEASE_ENVIRONMENT. Reading them is fine.";
export const ENTRY_REASON =
  "BLOCKED (release-guard): this runs the code that records the user's approvals, which only the chat hook " +
  "may run, and there is no override; the user approves a release by typing `approve release <id>` in " +
  `this chat.${FLOW}`;
export const PHRASE_REASON =
  "BLOCKED (release-guard): this types a release approval, which is the user's decision: they type " +
  "`approve release <id>` in this chat themselves.\nAgent: tell the user the manifest id.";

// The mint key by name (quotes and `+` squashed), or by a glob operand that matches it (LOW).
// A bare `*` matches it only where the directory part points into .playdreams/var (`ls *` passes).
const globMatchesKey = (t) => {
  const parts = t.split(/[\\/]/);
  const leaf = parts.pop();
  if (!/[*?[{]/.test(leaf)) return false;
  if (!/[^*?]/.test(leaf) && !/(?:^|\/)(?:\.playdreams|var|state)(?:\/|$)/i.test(parts.join("/")))
    return false;
  const src = leaf
    .replace(/[.+^$()|]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")
    .replace(/\{([^}]*)\}/g, (_, a) => `(?:${a.split(",").join("|")})`);
  try {
    return new RegExp(`^${src}$`, "i").test("release-mint.key");
  } catch {
    return false; // an unmatched `[` is literal to the shell too
  }
};
// A `git commit` message (-m/--message values, a heredoc fed to -F -) is text, not a read (M3).
const COMMIT_MSG = /(?:\s(?:-m|--message)(?:=|\s*)|\s-m)(?:"(?:[^"\\]|\\.)*"|'[^']*'|\S+)/g;
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g;
const withoutCommitText = (cmd) =>
  /\bgit\b[^\n;|&]*\bcommit\b/.test(cmd) ? cmd.replace(HEREDOC, "").replace(COMMIT_MSG, " ") : cmd;
export function mintKeyNamed(cmd) {
  const text = withoutCommitText(String(cmd));
  if (MINT_KEY.test(text.replace(SQUASH, ""))) return true;
  return text.split(/[\s"'`;|&<>()=,]+/).some((t) => t && globMatchesKey(t));
}

const norm = (p, cwd) =>
  (isAbsolute(String(p)) ? String(p) : resolve(cwd, String(p))).replaceAll("\\", "/");
const isProtected = (p, cwd) => typeof p === "string" && PROTECTED.test(norm(p, cwd));

/** The verdict; a refusal is lifted for a command that only mentions a name (harmless-shapes.mjs) or
 * only reads (only-reads.mjs), but never one that is `held`. */
const held = (d) => d.reason === KEY_REASON || /^(?:env|apply)$/.test(d.code);
export const decide = (payload) => judgeShapes(judge, payload, { reads: onlyReads, held });

function judge(payload) {
  try {
    const tool = payload?.tool_name ?? "";
    const ti = payload?.tool_input ?? {};
    const cwd = payload?.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
    if (WRITE_TOOLS.has(tool)) {
      const p = ti.file_path ?? ti.notebook_path;
      if (isProtected(p, cwd)) return { block: true, reason: WRITE_REASON, code: "store" };
      const dotenv = typeof p === "string" && DOTENV.test(basename(p.replaceAll("\\", "/")));
      return dotenv && CI_MENTION.test(JSON.stringify(ti))
        ? { block: true, reason: CI_REASON, code: "env" }
        : { block: false };
    }
    if (READ_TOOLS.has(tool)) {
      const p = [ti.file_path, ti.path].filter((v) => typeof v === "string");
      return p.some((v) => MINT_KEY.test(v))
        ? { block: true, reason: KEY_REASON, code: "store" }
        : { block: false };
    }
    if (tool === "SendMessage") {
      const text = JSON.stringify(ti);
      return PHRASE_RE.test(text)
        ? { block: true, reason: PHRASE_REASON, code: "apply" }
        : { block: false };
    }
    if (!SHELLS.has(tool) || typeof ti.command !== "string") return { block: false };
    const cmd = tool === "PowerShell" ? psStreams(ti.command) : ti.command;
    const dialect = { bash: tool === "Bash" }; // the Bash tool runs bash: `\"` is an escape there
    // The phrase as typed or squashed (`"approve rel""ease …"`); inert readers type nothing (M3).
    const inert = isInert(cmd, dialect);
    if (!inert && (PHRASE_RE.test(cmd) || /approverelease/i.test(cmd.replace(SQUASH, ""))))
      return { block: true, reason: PHRASE_REASON, code: "apply" };
    if ((ciForge(cmd) || ciDispatchCall(cmd)) && !inert)
      return { block: true, reason: CI_REASON, code: "env" };
    if (mintKeyNamed(cmd)) return { block: true, reason: KEY_REASON, code: "store" };
    if (approvalEntryHit(cmd, cwd, dialect))
      return { block: true, reason: ENTRY_REASON, code: "entry" };
    let io;
    try {
      io = shellWriteTargets(cmd, dialect);
    } catch {
      if (PROTECTED.test(cmd.replace(/["'`^+\s]/g, "").replaceAll("\\", "/")))
        return { block: true, reason: WRITE_REASON, code: "store" };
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
    const hit = (p) => isProtected(p, cwd) || (io.dirLost && PROTECTED.test(String(p)));
    const treeHit = (t) =>
      treeHits(t, cwd, [".playdreams/var/release"], io.dirLost, io.globs ?? []);
    if (
      io.targets.some(hit) ||
      io.suspects.some(hit) ||
      (io.trees ?? []).some(treeHit) ||
      (io.uncertain && PROTECTED.test(namedText(cmd).replaceAll("\\", "/")))
    )
      return { block: true, reason: WRITE_REASON, code: "store" };
    return (payload.unwrapped ? null : refusedForm(judge, payload)) ?? { block: false };
  } catch (e) {
    const failed = { block: true, reason: guardErrorReason("release-guard"), code: "error" };
    return limitDenial("release-guard", e) ?? failed;
  }
}
