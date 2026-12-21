// ATTEMPT VERDICT GUARD (Phase 2.3). An attempt counts as verified only on an independent verdict
// row (`run-log.mjs verdict`, lib/attempts.mjs). A worker grading its own attempt would make its
// self-report a verdict, so a subagent shell call that writes one is denied; the orchestrator (the
// main session, whose payload carries no agent_id) records it after reading the work or a review.
// Routed from pretool-shell-checks.mjs (no extra process).
//
// The command is TOKENIZED (lib/shell-lex.mjs), not regex-matched: quotes, bash backslashes and
// PowerShell backticks are removed, so `"verdict"`, `'verdict'`, `ver'di'ct` and `ver\`dict` are all
// the same argv word. A run-log script word followed by the subcommand `verdict` (flags, `=`-style
// included, skipped) is denied, and so is one inside `$(…)`, a heredoc body or a quoted
// `bash -c` / `-Command` string. Still spelling-level — a speed bump, not a capability boundary.
import {
  extractSubs,
  normalizeContinuations,
  stripHeredocs,
  tokenize,
} from "../scripts/lib/shell-lex.mjs";

const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const VERDICT_CMD_RE = /run-log(?:\.mjs)?["']?\s+verdict\b/;
const SCRIPT_RE = /(?:^|[\\/])run-log(?:\.mjs)?$/;

// PowerShell's escape is the backtick: `x is x (the special `n/`t cannot spell a letter of a name).
const psUnescape = (s) => s.replace(/`(.)/g, "$1");
const isScript = (v) => SCRIPT_RE.test(v) || SCRIPT_RE.test(v.replaceAll("\\", ""));
const bare = (v) => v.replace(/[\\`]/g, "");

/** True when `cmd` (one shell's source) runs `run-log.mjs verdict` anywhere. */
export function runsVerdict(cmd, ps = false, depth = 0) {
  if (depth > 3) return false;
  const src = normalizeContinuations(ps ? psUnescape(cmd) : cmd);
  const { stripped, bodies } = stripHeredocs(src);
  const { blanked, subs } = ps ? { blanked: stripped, subs: [] } : extractSubs(stripped);
  const toks = tokenize(blanked);
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== "word") continue;
    if (t.quoted && /\s/.test(t.v) && runsVerdict(t.v, ps, depth + 1)) return true;
    if (!isScript(t.v)) continue;
    for (let j = i + 1; j < toks.length && toks[j].t !== "sep"; j++) {
      const w = toks[j];
      if (w.t === "redir") j++;
      else if (w.t === "word" && !w.v.startsWith("-")) {
        if (bare(w.v) === "verdict") return true;
        break;
      }
    }
  }
  return [...subs, ...bodies].some((s) => runsVerdict(s, ps, depth + 1));
}

export function decide(payload) {
  if (!payload?.agent_id || !SHELL_TOOLS.has(payload.tool_name)) return { block: false };
  const cmd = String(payload.tool_input?.command ?? "");
  const ps = payload.tool_name === "PowerShell";
  if (!VERDICT_CMD_RE.test(cmd) && !runsVerdict(cmd, ps)) return { block: false };
  return {
    block: true,
    reason:
      "[attempt-verdict-guard] a subagent cannot record an attempt verdict: its own report is a claim. " +
      "End with your RESULT block; the orchestrator records the verdict (run-log.mjs verdict).",
  };
}
