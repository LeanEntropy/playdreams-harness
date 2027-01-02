// AGENT MEMORY in the web track, whose list of checks (lib/codex-checks.mjs) has none of the
// dispatchers that carry it in a full project (dispatch-tool-checks, ownership-grant, stop-dispatch).
// The same functions, one per event; delivery at SubagentStart is memory-replay-start.mjs, prompts are
// prompt-record.mjs. Never blocks, always exits 0, and silent but for the one line below.
//   PreToolUse Agent     what this child agent is about, for its start
//   SubagentStop, Stop   `lesson:` and `wrong:` lines of the final message; Stop tells the owner once
//                        when an agent objects to a ruling
import { isEntrypoint } from "../scripts/entrypoint.mjs";

export async function route(payload, { root } = {}) {
  const at = root ?? process.env.HARNESS_PROJECT_DIR ?? payload?.cwd ?? process.cwd();
  const event = payload?.hook_event_name;
  if (event === "PreToolUse")
    return (await import("./memory-replay-start.mjs")).recordPending(payload, { root: at });
  if (event !== "Stop" && event !== "SubagentStop") return null;
  const { onStop, onSubagentStop } = await import("../scripts/lib/agent-lesson-hooks.mjs");
  if (event === "SubagentStop") return onSubagentStop(payload, { root: at });
  await onStop(payload, { root: at });
  const { takeObjections } = await import("../scripts/lib/memory-objections.mjs");
  const lines = takeObjections(at);
  return lines.length ? { systemMessage: lines.join("\n") } : null;
}

if (isEntrypoint(import.meta.url)) {
  try {
    const { readStdinJson } = await import("./hook-io.mjs");
    const r = await route(await readStdinJson());
    if (r?.systemMessage) process.stdout.write(JSON.stringify({ systemMessage: r.systemMessage }));
  } catch {
    /* memory never stops a turn */
  }
  process.exit(0);
}
