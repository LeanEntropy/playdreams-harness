/**
 * Reference-teardown leak WARNINGS. This hook never blocks. Two cores, routed by the dispatchers:
 *
 *   decide(payload)   PreToolUse on Bash/PowerShell. On a `git commit`, whenever this project holds
 *                     teardown material, run the leak scan (scripts/teardown-leak-guard.mjs): every
 *                     research-derived copy is added to the managed .gitignore block, and the agent
 *                     gets a warning to relay — "allowed for testing, will block any production/
 *                     release build", plus the exact `git rm --cached` for a file already tracked.
 *   runStopGate(opts) Stop. The same scan at turn end; its warning goes to the user as a
 *                     systemMessage, never a block.
 *
 * THE POLICY (owner decision): testing with research-derived assets is allowed; RELEASING them is
 * not. Commits are protected by .gitignore (the teardown directory itself is gitignored; copies found
 * in the game are ignored on detection), not by denying the commit. The only hard refusals are the
 * production/release paths — export-android --release, export-ios, store-deploy bundle|upload — via
 * exportLeakCheck(..., { release: true }). The SessionStart banner repeats the warning while a
 * finding is open.
 *
 * Inert, at zero cost, without a teardown: the scan (two git spawns) runs only when a teardown
 * directory or a registered manifest exists, whatever the workflow switch says.
 */
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { leakWarning, teardownPresent } from "../scripts/teardown-config.mjs";
import { runLeakGuard } from "../scripts/teardown-leak-guard.mjs";
import { GIT_OPTS_WITH_VALUE, isGitBinary, lex } from "./stash-scope-gate.mjs";

/** Is this segment a `git … commit …` invocation? */
export function isGitCommit(tokens) {
  const t = Array.isArray(tokens) ? tokens : [];
  let i = 0;
  while (i < t.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i])) i++;
  if (i >= t.length || !isGitBinary(t[i])) return false;
  i++;
  while (i < t.length && t[i].startsWith("-")) {
    const opt = t[i++];
    if (!opt.includes("=") && GIT_OPTS_WITH_VALUE.has(opt)) i++;
  }
  return t[i] === "commit";
}

function warning(r) {
  if (r.open?.length) return leakWarning(r.open);
  if (r.warnings?.length)
    return `NOTE (reference teardown): ${r.warnings.length} file(s) are NAMED like reference-extracted assets (advisory — check they are our own work): ${r.warnings
      .slice(0, 3)
      .map((f) => f.path)
      .join(", ")}`;
  return null;
}

export function decide(payload, { root = null, scan = runLeakGuard } = {}) {
  const tool = payload?.tool_name ?? "";
  if (tool !== "Bash" && tool !== "PowerShell") return { block: false };
  const cmd = payload?.tool_input?.command;
  if (typeof cmd !== "string" || !cmd.includes("commit")) return { block: false }; // cheap reject
  if (!lex(cmd).some(isGitCommit)) return { block: false };
  const base = root ?? process.env.CLAUDE_PROJECT_DIR ?? payload?.cwd ?? process.cwd();
  if (!teardownPresent(base)) return { block: false };
  const reason = warning(scan(base, { fast: true }));
  return reason ? { block: false, warn: true, reason } : { block: false };
}

/** Stop core: never blocks; { block: false, notice? } — the dispatcher shows a notice to the user. */
export function runStopGate({ cwd = process.cwd(), scan = runLeakGuard } = {}) {
  if (!teardownPresent(cwd)) return { block: false };
  const r = scan(cwd, { fast: true });
  return r.open?.length ? { block: false, notice: leakWarning(r.open) } : { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (d.warn) process.stderr.write(`${d.reason}\n`);
  process.exit(0);
}
