// How much work a guard does on one command. Past a limit it cannot say what the command does, and a
// hook that runs out of memory or time decides nothing, so the call would run unjudged: a limit
// therefore throws, and every guard refuses on it.
import vm from "node:vm";

const MAX_COMMAND = 400_000; // characters in one command
export const MAX_FORMS = 64; // readings of one command (shell-unwrap.mjs)
export const MAX_EXPANDED = 200_000; // characters filling in variables may add
export const MAX_MS = 3_000; // for one guard's readings of one command

export class GuardLimit extends Error {}

export const limitReason = (name) =>
  `BLOCKED (${name}): this command is too long or too nested for the guard to check, so the user runs it ` +
  "with the `!` prefix or in a terminal.\nAgent: split it into shorter commands.";
/** The refusal for an error raised while judging: a limit says so, anything else is null. */
export const limitDenial = (name, error) =>
  error instanceof GuardLimit
    ? { block: true, reason: limitReason(name), code: "limit", limit: true }
    : null;
/** The same, or `reason` when the guard itself failed. */
export const errorDenial = (name, error, reason) =>
  limitDenial(name, error) ?? { block: true, reason };

const MAX_JUDGE_MS = 7_000; // for one whole tool call, below any timeout the hook settings give
const SLOT = Symbol.for("playdreams.guard.judge");
const run = new vm.Script(`globalThis[Symbol.for("playdreams.guard.judge")]()`);
/**
 * `judge()`, stopped after `ms` even inside one long regular expression. A hook the runtime has to
 * kill for taking too long decides nothing and the call runs, so this throws GuardLimit first.
 */
export function inTime(judge, ms = MAX_JUDGE_MS) {
  globalThis[SLOT] = judge;
  try {
    return run.runInThisContext({ timeout: ms });
  } catch (e) {
    throw e?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT" ? new GuardLimit() : e;
  } finally {
    delete globalThis[SLOT];
  }
}

/** Judge one tool call within the limits of size and time: past either it throws GuardLimit. */
export function limited(payload, judge) {
  if (String(payload?.tool_input?.command ?? "").length > MAX_COMMAND) throw new GuardLimit();
  return inTime(judge);
}

/** A dispatcher's whole run within the limits; another error is the caller's to refuse on. */
export function limitedDispatch(gate, payload, run) {
  try {
    return limited(payload, run);
  } catch (e) {
    const d = limitDenial(gate, e);
    if (!d) throw e;
    return { block: true, gate, message: d.reason, advisories: [] };
  }
}
