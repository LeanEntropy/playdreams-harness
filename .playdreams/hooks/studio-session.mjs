// SessionStart (startup|clear|resume|compact), synchronous, every profile. Records this Claude Code
// process's permission mode for studio_jen_open's "match" (lib/permission-mode.mjs). Inside the
// harness-launched Jen session (a launch credential in PLAYDREAMS_STUDIO_LAUNCH) it also records her
// current session id and transcript path for the launch generation and prints her brief
// (lib/studio-jen-track.mjs). stdout is added to the session's context; exit 0 always, never blocks.
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { asPid } from "../scripts/lib/claude-pid.mjs";
import { recordMode } from "../scripts/lib/permission-mode.mjs";
import { readStdinJson } from "./hook-io.mjs";

/** → the text to print (possibly ""). `track` is the Jen tracker (injectable). */
export async function run(payload, { env = process.env, track = null } = {}) {
  const root = env.CLAUDE_PROJECT_DIR || payload?.cwd || process.cwd();
  const claudePid = asPid(env.CLAUDE_PID);
  if (claudePid && typeof payload?.permission_mode === "string")
    recordMode(root, claudePid, payload.permission_mode, { source: "session-start" });
  if (!env.PLAYDREAMS_STUDIO_LAUNCH) return "";
  try {
    const t = track ?? (await import("../scripts/lib/studio-jen-track.mjs")).trackSessionStart;
    return (await t(root, payload, { env, claudePid })) ?? "";
  } catch {
    return "";
  }
}

if (isEntrypoint(import.meta.url)) {
  const payload = await readStdinJson();
  let out = "";
  try {
    out = await run(payload);
  } catch {
    out = "";
  }
  if (out) process.stdout.write(out.endsWith("\n") ? out : `${out}\n`);
  process.exit(0);
}
