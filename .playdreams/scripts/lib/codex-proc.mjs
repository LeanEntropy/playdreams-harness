// Process identity and process-tree kill for the Codex review wrapper (codex integration plan §2.9).
// Re-exported by codex-review-launch.mjs; split out so the run, harvest and lock layers share one
// definition without importing the launch module.
//
// IDENTITY = PID + START TIME. A pid alone is not a process: once a run dies its pid can be handed
// to an unrelated process, and a liveness check would then keep a lock forever (or a deadline kill
// would hit a stranger). So every pid the wrapper records carries the process's start time, and two
// observations are the same process only when both match. An unreadable start time is `null` and
// is treated conservatively: never as proof of reuse (the lock is kept), never as licence to kill
// on a deadline (codex-review-harvest.mjs).
import { readFileSync } from "node:fs";
import { execFileSync } from "./env-child.mjs";
import { sleepSync } from "./memory-lock.mjs";

/** Linux: has the process exited and only awaits its parent's wait() (state Z, or X)? */
function isZombie(pid) {
  if (process.platform !== "linux") return false;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return /^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
  } catch {
    return false;
  }
}

/**
 * Is the pid alive? `kill(pid, 0)` signals nothing and works on Windows too. EPERM means the process
 * exists but is not ours — still alive. A zombie answers kill(0) but has exited: not alive, or a
 * killed run reads as running for as long as its parent (or a container's init) does not reap it.
 */
export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return !isZombie(pid);
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/** Field 22 of /proc/<pid>/stat (start time in clock ticks since boot), parsed past the comm field. */
export function linuxStartTicks(statText) {
  const s = String(statText ?? "");
  const close = s.lastIndexOf(")");
  if (close < 0) return null;
  const fields = s
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  return /^\d+$/.test(fields[19] ?? "") ? fields[19] : null;
}

/**
 * An opaque, comparable start-time string for `pid`, or null when it cannot be read. Linux reads
 * /proc (no spawn); Windows asks PowerShell for the start time as a UTC FILETIME; other POSIX
 * systems (macOS) read `ps -o lstart=`.
 */
export function processStartTime(pid, { platform = process.platform, exec = execFileSync } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    if (platform === "linux") {
      const t = linuxStartTicks(readFileSync(`/proc/${pid}/stat`, "utf8"));
      return t ? `linux:${t}` : null;
    }
    if (platform === "win32") {
      const out = String(
        exec(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToFileTimeUtc()`,
          ],
          { encoding: "utf8", windowsHide: true, timeout: 30_000 },
        ),
      ).trim();
      return /^\d+$/.test(out) ? `win:${out}` : null;
    }
    const out = String(
      exec("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 10_000 }),
    ).trim();
    return out ? `ps:${out.replace(/\s+/g, " ")}` : null;
  } catch {
    return null;
  }
}

/**
 * Is the process recorded as (pid, startTime) still running? A known start time that differs from
 * the current one is PID reuse: the recorded process is gone. Unknown on either side keeps the
 * liveness answer (conservative).
 */
export function sameProcess(pid, recordedStart, proc = defaultProc) {
  if (!proc.isAlive(pid)) return false;
  if (!recordedStart) return true;
  const now = proc.startTime(pid);
  return now == null || now === recordedStart;
}

/**
 * Kill `pid` and every descendant. Windows: `taskkill /PID <pid> /T /F` (the tree by parent pid).
 * POSIX: the run is launched as its own process-group leader (detached spawn), so the group is
 * signalled; a non-leader falls back to the pid alone. Never throws.
 */
export function killPidTree(pid, { platform = process.platform, exec = execFileSync } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (platform === "win32") {
    try {
      exec("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 30_000,
      });
      return true;
    } catch {
      return false; // already gone (exit 128) or not ours
    }
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGKILL");
      return true;
    } catch {
      /* not a group leader, or already gone */
    }
  }
  return false;
}

/** Poll until the recorded process is gone or `ms` elapse. Returns true when it exited. */
export function waitExit(pid, recordedStart, ms = 5_000, proc = defaultProc) {
  const until = Date.now() + ms;
  for (;;) {
    if (!sameProcess(pid, recordedStart, proc)) return true;
    if (Date.now() >= until) return false;
    sleepSync(100);
  }
}

export const defaultProc = Object.freeze({
  isAlive,
  startTime: (pid) => processStartTime(pid),
  kill: (pid) => killPidTree(pid),
});
