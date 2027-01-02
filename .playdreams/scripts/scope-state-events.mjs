// THE TWO SIDE EFFECTS A LEDGER STAMP HAS BESIDES THE SAVE — split out of scope-state-cli.mjs so
// the CLI stays a command table and these keep their one shared property: BEST-EFFORT.
//
// A stamp is the user's decision. Neither the timing telemetry nor the lesson-channel source event
// may ever fail it, so neither ever throws into the stamping command, and both import lazily — the
// pure transition functions in scope-state.mjs stay side-effect-free, and a CLI run that stamps
// nothing loads neither module.
//
// BEST-EFFORT IS NOT SILENT. The failure was swallowed here AND again inside recordTransition, so a
// broken lesson channel produced no event and no signal — it looked exactly like a stamp with
// nothing to learn from. Best-effort now means "does not fail the command", not "says nothing":
// one line to stderr naming the reason.
/** One toggle-gated telemetry event (the gate/stage timing signal). Never throws. */
export async function emit(kind, data) {
  try {
    const { appendEvent } = await import("./telemetry.mjs");
    appendEvent(kind, data);
  } catch {
    /* telemetry is best-effort */
  }
}

/**
 * The lesson channel's SOURCE EVENT: one ledger line per state EDGE (lesson-events.mjs), so a
 * re-run of the same stamp yields no second event.
 */
export async function learn(kind, before, after, name, io = console) {
  try {
    const { recordTransition } = await import("./lesson-events.mjs");
    recordTransition({ kind, before, after, name }, io);
  } catch (e) {
    // A lesson event never blocks a stamp — but a channel that fails in silence is a channel
    // nobody knows is dead.
    io.error(`[lessons] event not recorded: ${e?.message ?? e}`);
  }
}
