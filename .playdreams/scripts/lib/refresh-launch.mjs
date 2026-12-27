// refresh-launch — the SINGLE detached launch of refresh-scheduler.mjs per SessionStart process.
// Both the [update] check (update-check.mjs) and the [tools] block ask for a refresh; whichever asks
// first spawns the one child and every later ask in the same process is a no-op, so a session start
// never pays for two spawns. The child decides which jobs are due and takes the scheduler lock.
// Node builtins plus env-child only: this module is loaded on the SessionStart path.
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "./env-child.mjs";

export const SCHEDULER = fileURLToPath(new URL("../refresh-scheduler.mjs", import.meta.url));
let launched = false;

/** Fire the scheduler detached, once per process. Returns true when this call spawned it. */
export function launchScheduler(root, { spawnFn = spawn } = {}) {
  if (launched) return false;
  // Never a real background refresh from a test: it asks npm and GitHub.
  const { NODE_TEST_CONTEXT, PLAYDREAMS_TEST_CHILD } = process.env;
  if (spawnFn === spawn && (NODE_TEST_CONTEXT || PLAYDREAMS_TEST_CHILD)) return false;
  launched = true;
  const child = spawnFn(process.execPath, [SCHEDULER, "--run", "--root", root], {
    cwd: nodePath.dirname(SCHEDULER),
    harnessChild: true, // the child re-resolves config itself; keeps GITHUB_TOKEN / GH_TOKEN
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child?.unref?.();
  return true;
}

/** Tests only: forget that this process already launched. */
export function resetLaunchForTests() {
  launched = false;
}
