// verdict-outcome — keep an intended "no" apart from a tool that failed to answer (agent-structure
// Phase 2, item 2.2). A verdict script's exit 1 used to mean both "Jen rejected it" and "the
// script crashed", so telemetry could not tell a strict gate from a broken one.
//
// THE OUTCOMES, AND THEIR EXIT CODES. Both non-pass outcomes stay non-zero, so a caller that checks
// `!= 0` never starts passing silently:
//   pass         0  the subject was judged and is good
//   verdict-no   1  the subject was judged and found wanting (unchanged: it was already 1)
//   unverifiable 2  verdict.mjs's own third state (unchanged)
//   tool-failed  4  the instrument could not answer: a crash, a missing engine, a timeout, a write
//                   that failed, an input it cannot decode. 3 stays verdict.mjs's `absent`.
// Usage errors (a bad flag, a missing argument) keep their old exit 1 and declare nothing: they are a
// wrong call, not a verdict and not a broken tool.
//
// TELEMETRY. `declareOutcome` leaves the outcome on the process under a global symbol; the
// script-run stamp's exit listener (lib/pipeline-event.mjs) writes it as the tool-run row's
// `outcome` (verdict-no | tool-failed, failReason = the status code) instead of guessing from the
// exit code; pass stays `ok` and unverifiable stays `other`. Symbol.for, never an import, so a hook that
// imports a verdict script loads nothing from the telemetry graph.
import { EXIT } from "../verdict.mjs";

export const OUTCOME_EXIT = Object.freeze({
  pass: EXIT.pass,
  "verdict-no": EXIT.fail,
  unverifiable: EXIT.unverifiable,
  "tool-failed": 4,
});

export const SCRIPT_OUTCOME = Symbol.for("playdreams.scriptOutcome");

const REASON_RE = /^[A-Za-z0-9_.:-]{1,48}$/;

/** Record this run's outcome for the tool-run row. `reason` is a code (a status), never text. */
export function declareOutcome(outcome, reason, proc = process) {
  if (!Object.hasOwn(OUTCOME_EXIT, outcome)) throw new Error(`unknown outcome ${outcome}`);
  const r = typeof reason === "string" && REASON_RE.test(reason) ? reason : undefined;
  // The row keeps its old words for the old states: pass is `ok`, unverifiable is `other` + exit:2.
  proc[SCRIPT_OUTCOME] =
    outcome === "pass"
      ? { outcome: "ok" }
      : outcome === "unverifiable"
        ? { outcome: "other", failReason: "exit:2" }
        : { outcome, ...(r ? { failReason: r } : {}) };
  return OUTCOME_EXIT[outcome];
}

/** A verdict.mjs verdict tagged with its outcome (frozen like the original). */
export const withOutcome = (v, outcome, reason) =>
  Object.freeze({ ...v, outcome, ...(reason ? { outcomeReason: reason } : {}) });

/** The outcome of a verdict: its own tag, else pass/unverifiable from its status, else null. */
export function outcomeOfVerdict(v) {
  if (v?.outcome) return v.outcome;
  if (v?.status === "pass") return "pass";
  if (v?.status === "unverifiable") return "unverifiable";
  return null;
}

/** Print a verdict via verdict.mjs `report`, declare its outcome, return the exit code. */
export function reportOutcome(report, tool, v, proc = process) {
  const code = report(tool, v);
  const outcome = outcomeOfVerdict(v);
  return outcome ? declareOutcome(outcome, v.outcomeReason ?? v.status, proc) : code;
}

// Runner statuses (run-smoke / run-capture result objects). Everything not ok and not listed here is
// a judgement of the game: runtime errors, a hollow soak, no tests, a blank or wrong-size frame, a
// game that crashed or never reached its capture point.
const UNVERIFIABLE = new Set(["import_unverifiable"]);
const TOOL_FAILED = new Set([
  "godot_missing",
  "gut_missing",
  "timeout", // killed at the budget: the runner got no answer
  "warnings_unverifiable", // the warning allowlist could not be read
  "unverified", // the saved frame could not be decoded or located
]);

/** run-smoke / run-capture result -> outcome. `ok` is smoke's flag; capture passes on status "ok". */
export function runnerOutcome(r) {
  if (r?.ok === true || (r?.ok === undefined && r?.status === "ok")) return "pass";
  if (UNVERIFIABLE.has(r?.status)) return "unverifiable";
  if (TOOL_FAILED.has(r?.status)) return "tool-failed";
  return "verdict-no";
}

/**
 * Any uncaught throw or rejection in a verdict CLI is a tool failure: print one line, declare it,
 * exit 4 (Node's default would be exit 1, the verdict-no code). Install from the entry only.
 */
export function installCrashGuard(tool, proc = process) {
  const crash = (e) => {
    const name = e?.constructor?.name ?? "Error";
    proc.stderr?.write?.(`[${tool}] TOOL-FAILED: ${name}: ${e?.message ?? String(e)}\n`);
    if (e?.stack) proc.stderr?.write?.(`${e.stack}\n`);
    proc.exit(declareOutcome("tool-failed", REASON_RE.test(name) ? name : "throw", proc));
  };
  proc.on("uncaughtException", crash);
  proc.on("unhandledRejection", crash);
}
