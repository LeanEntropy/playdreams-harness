// long-run — waits for a build that may take long. It ends by itself, or is stopped when it shows no sign of
// life (no output, and none of its processes works), or at the upper limit (lib/time-limits.mjs). Stopping
// also ends what it started, for example its Gradle daemon, and nothing else.
import { processFamily, processTable } from "./process-family.mjs";
import { CLOSE_GRACE_MS, killTree } from "./smoke-child.mjs";
import { LIMIT_HINT, spell, timeLimits } from "./time-limits.mjs";

const LOOK_EVERY_MS = 30_000;
const SAY_EVERY_MS = 60_000;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function endFamily(child, family, table) {
  const ours = new Set((family?.live(await table()) ?? []).map((r) => r.pid));
  await killTree(child);
  if (!ours.size) return;
  // Read again: an ID can go to another program at any moment.
  for (const { pid } of family.live(await table()))
    try {
      if (ours.has(pid)) process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
}

/**
 * → { code, signal, output } when it ended, { error, output } when it never started, or
 * { unfinished: true, reason, output } when it was stopped here. Output also goes to `onOutput`.
 */
export function longRun(
  child,
  {
    limits = timeLimits(),
    what = "the build",
    say = () => {},
    onOutput,
    table = processTable,
  } = {},
) {
  const { totalMs, quietMs, lookMs = LOOK_EVERY_MS } = limits;
  return new Promise((resolve) => {
    const started = Date.now();
    const family = child.pid ? processFamily(child.pid) : null;
    let output = "";
    let alive = started;
    let said = started;
    let over = false;
    let looking = false;
    let closed;
    const ended = new Promise((done) => {
      closed = done;
    });
    const settle = (result) => {
      if (over) return;
      over = true;
      clearInterval(timer);
      resolve({ ...result, output });
    };
    const stop = async (why) => {
      over = true;
      clearInterval(timer);
      say(`${what} ${why}. Stopping it`);
      await endFamily(child, family, table);
      const grace = wait(CLOSE_GRACE_MS);
      await Promise.race([ended, grace]);
      child.stdout?.destroy?.();
      child.stderr?.destroy?.();
      resolve({ unfinished: true, reason: `not finished: ${what} ${why} (${LIMIT_HINT})`, output });
    };
    const look = async () => {
      if (over || looking) return;
      const now = Date.now();
      if (now - started >= totalMs) return stop(`reached the limit of ${spell(totalMs)}`);
      if (now - said >= SAY_EVERY_MS) {
        said = now;
        say(`${what}: still running after ${spell(now - started)}`);
      }
      looking = true;
      const working = family?.working(await table()) ?? null; // null: can't be told, so go on
      looking = false;
      if (over) return;
      if (working) alive = Date.now();
      else if (working === false && Date.now() - alive >= quietMs)
        return stop(`showed no sign of life for ${spell(quietMs)}`);
    };
    const timer = setInterval(look, Math.min(lookMs, quietMs, totalMs));
    const add = (stream) => (data) => {
      output += data;
      alive = Date.now();
      onOutput?.(data, stream);
    };
    child.stdout?.on("data", add("stdout"));
    child.stderr?.on("data", add("stderr"));
    child.on("error", (error) => settle({ error }));
    child.on("close", (code, signal) => {
      closed();
      settle({ code, signal });
    });
  });
}
