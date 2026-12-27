// smoke-child — supervises one spawned Godot child for run-smoke.mjs (extracted for the 300-line
// cap): collects stdout+stderr, enforces the timeout, and settles exactly once.
//
// TIMEOUT CONTRACT (I055): a hung child is KILLED and the run resolves
//   { status:"timeout", ok:false, elapsedMs, tail: <at most the last 40 output lines> }
// — never the whole output (a 15-minute suite's log is not a verdict), and never a child left
// running behind a resolved promise. The kill takes the WHOLE process tree: `child.kill()` alone
// leaves descendants alive on Windows (and a grandchild holding the stdout pipe keeps `close` from
// ever firing). Windows: `taskkill /PID <pid> /T /F`; POSIX: the child is spawned as a process-group
// leader (spawnSmokeChild) and the group is signalled. The timeout verdict resolves only after the
// child has closed (bounded by CLOSE_GRACE_MS so a wedged kill can never hang the runner).
import { spawn } from "./env-child.mjs";
import { systemTool } from "./windows-tools.mjs";

export const TAIL_LINES = 40;
export const CLOSE_GRACE_MS = 5000;

// Pure: the last `n` non-trailing lines of combined output.
export function tailLines(output, n = TAIL_LINES) {
  const lines = String(output).split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-n);
}

// Spawn a supervised child: on POSIX as its own process-group leader so killTree can signal the group.
export function spawnSmokeChild(cmd, args, opts = {}) {
  return spawn(cmd, args, { ...opts, detached: process.platform !== "win32" });
}

// Kill `child` and its descendants. Resolves when the kill command (if any) has finished.
export function killTree(child, { platform = process.platform } = {}) {
  const fallback = () => {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  };
  const pid = child?.pid;
  if (!pid) return Promise.resolve(fallback());
  if (platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      fallback(); // not a group leader (spawned without spawnSmokeChild), or already gone
    }
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let k;
    try {
      const { file, options } = systemTool("taskkill");
      k = spawn(file, ["/PID", String(pid), "/T", "/F"], { ...options, stdio: "ignore" });
    } catch {
      fallback();
      resolve();
      return;
    }
    k.on("error", () => {
      fallback();
      resolve();
    });
    k.on("close", (code) => {
      if (code !== 0) fallback();
      resolve();
    });
  });
}

// Supervise `child`. `onClose(code, output)` builds the result of a normal exit; `onTimeout`
// (optional) adds fields to the timeout result. Resolves once; kills the child tree on timeout.
export function superviseChild(child, { timeoutMs, onClose, onTimeout = () => ({}) }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let out = "";
    let settled = false;
    let closed = false;
    const closeWaiters = [];
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      const result = {
        status: "timeout",
        ok: false,
        // Node may fire a timer a millisecond early against Date.now(); the budget did elapse.
        elapsedMs: Math.max(timeoutMs, Date.now() - started),
        timeoutMs,
        tail: tailLines(out),
        ...onTimeout(),
      };
      await killTree(child);
      if (!closed)
        await new Promise((done) => {
          const grace = setTimeout(done, CLOSE_GRACE_MS);
          closeWaiters.push(() => {
            clearTimeout(grace);
            done();
          });
        });
      resolve(result);
    }, timeoutMs);
    child.on("error", (e) => finish({ status: "godot_missing", ok: false, stderr: String(e) }));
    // SCRIPT ERROR goes to stderr, GUT output to stdout — collect both.
    child.stdout?.on("data", (d) => {
      out += d.toString();
    });
    child.stderr?.on("data", (d) => {
      out += d.toString();
    });
    child.on("close", (code) => {
      closed = true;
      for (const w of closeWaiters.splice(0)) w();
      finish(onClose(code, out));
    });
  });
}
