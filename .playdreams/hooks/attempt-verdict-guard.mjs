// ATTEMPT VERDICT GUARD (Phase 2.3). An attempt counts as verified only on an independent verdict
// row (`run-log.mjs verdict`, lib/attempts.mjs). A worker grading its own attempt would make its
// self-report a verdict, so a subagent shell call that writes one is denied; the orchestrator (the
// main session, whose payload carries no agent_id) records it after reading the work or a review.
// Routed from pretool-shell-checks.mjs (no extra process).
//
// Judged by what the command runs (lib/shell-runs.mjs), quotes and escapes removed: a run-log script
// followed by the subcommand `verdict`, flags skipped, also inside `$(…)`, `bash -c` or a script it feeds
// to a shell. The words in a search, a message or a note are no verdict.
import { inlineCode, runsScript } from "./lib/shell-runs.mjs";

const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const SCRIPT_RE = /(?:^|[\\/])run-log(?:\.mjs)?$/;

const IN_CODE = /run-log(?:\.mjs)?["'`,\s]+verdict\b/;

export function decide(payload) {
  if (!payload?.agent_id || !SHELL_TOOLS.has(payload.tool_name)) return { block: false };
  const cmd = String(payload.tool_input?.command ?? "");
  const first = (args) => args.find((v) => !v.startsWith("-")) === "verdict";
  if (!cmd.includes("run-log")) return { block: false };
  const starts = (code) => /exec|spawn/.test(code) && IN_CODE.test(code);
  if (
    !runsScript(cmd, payload.tool_name, SCRIPT_RE, first) &&
    !inlineCode(cmd, payload.tool_name).some(starts)
  )
    return { block: false };
  return {
    block: true,
    reason:
      "[attempt-verdict-guard] a subagent cannot record an attempt verdict: its own report is a claim. " +
      "End with your RESULT block; the orchestrator records the verdict (run-log.mjs verdict).",
  };
}
