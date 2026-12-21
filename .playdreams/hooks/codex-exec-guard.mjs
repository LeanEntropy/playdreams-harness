/**
 * PreToolUse (Bash, PowerShell): direct Codex CLI use is allowed for any purpose in every
 * project (owner decision 2026-12-16). For reviews, codex-review.mjs is recommended because
 * it adds the reviewer floor, the cost ceiling and the run proof.
 *
 * Only owner-authority actions are denied. Agents cannot attest model tiers or change the
 * wrapper's cost ceiling (codex-review.mjs models attest|ceiling), sign or publish policy,
 * sign releases, handle signing keys or skip update verification. Release build and verify are
 * allowed. The scanner also flags inline Node code naming owner modules and Node argv or
 * NODE_OPTIONS naming signing modules. The user can run these actions with the `!` prefix
 * or in their own terminal.
 *
 * This lexical check catches accidental use. It cannot sandbox code in script files or
 * resolve every module name, alias or environment assignment constructed at runtime.
 */
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { BASH, findCodexLaunches, PS } from "./codex-exec-analyze.mjs";

export function reason(hits) {
  const own = hits.find((hit) => hit.owner === true);
  if (!own) return undefined;
  if (own.unsignedUpdate)
    return (
      "BLOCKED (codex-exec-guard) Only the user may skip publisher verification. " +
      "See docs/updating-and-removing.md § Signed updates. " +
      "The user can run it themselves with the `!` prefix or in their own terminal. " +
      "Commands they type with `!` skip PreToolUse."
    );
  return [
    `BLOCKED (codex-exec-guard): ${own.what} is OWNER-RUN ONLY — the owner controls review spend, model attestations, policy publication and release signing keys.`,
    "  Ask the user to run it themselves with the `!` prefix or in their own terminal.",
  ].join("\n");
}

// The pre-check may skip the scanner only when the shell could not possibly run codex: quote
// characters and every dialect's escape (\ bash, ` PowerShell, ^ cmd) are removed first, so
// c"o"dex, co\dex, co`dex and co^dex still reach the scanner. Never stricter than the shell.
// The signing CLIs and unsigned updates reach it too, and so do `data:` URLs and
// percent-escapes, which can spell a module name the plain text does not show. Every node / bun /
// deno call is scanned: a renamed copy of an owner CLI is found by its content (M1).
const MENTION =
  /codex|compat|release-sign|update-harness|engine-switch|--allow-unsigned|data:|%[0-9a-f]{2}|\b(?:node|bun|deno)\b|-e(?:c|nc\w*)?\s/i;
const UNSPELL = /["'`^\\]/g;
// Line continuations (bash `\`+newline, PowerShell backtick+newline, cmd `^`+newline) join lines
// for the shell, so they are joined before the pre-check's single-line patterns.
const CONTINUATION = /[\\`^]\r?\n/g;
export const mentionsCodex = (command) =>
  MENTION.test(command.replace(CONTINUATION, "").replace(UNSPELL, ""));

export function decide(payload) {
  const tool = payload?.tool_name;
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  const command = payload?.tool_input?.command;
  if (typeof command !== "string" || !mentionsCodex(command)) return { block: false };
  const hits = findCodexLaunches(command, tool === "Bash" ? BASH : PS, payload?.cwd);
  const denial = reason(hits);
  return denial ? { block: true, reason: denial } : { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (d.block) writeDeny(d.reason);
  process.exit(0);
}
