// Process identity and the identity-checked signal, per OS — the primitives under lib/proc-lease.mjs.
//
// IDENTITY = what makes a pid one particular process: Linux the boot id plus the start ticks in
// /proc/<pid>/stat (read with no spawn), Windows the start time as a UTC FILETIME, macOS the `ps`
// start time plus the command. Null means unreadable — never proof of anything.
//
// THE CHECKED SIGNAL. A kill decided from another process re-checks the identity and signals in ONE
// step with nothing between them that could let the pid change hands: Linux re-reads /proc and
// signals synchronously (no spawn, no await); macOS does one `ps` read, then the signal; Windows runs
// one PowerShell that opens the process, compares its start time and kills while holding that
// handle (descendants only when they were created after the root). Results:
//   signalled | gone | not-ours | unverifiable, and on Windows also survivors (the root was killed,
//   part of its tree was not)
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { linuxStartTicks } from "./codex-proc.mjs";
import { execFile, execFileSync } from "./env-child.mjs";

const PS_ARGS = ["-NoProfile", "-NonInteractive", "-Command"];
const okPid = (pid) => Number.isInteger(pid) && pid > 0;

/** Linux identity from the boot id text and the /proc/<pid>/stat text. */
export function linuxIdentityFrom(bootText, statText) {
  const boot = String(bootText ?? "").trim();
  const ticks = linuxStartTicks(statText);
  return boot && ticks ? `linux:${boot}:${ticks}` : null;
}

/** Windows identity from PowerShell's `StartTime.ToFileTimeUtc()` output. */
export function winIdentityFrom(out) {
  const s = String(out ?? "").trim();
  return /^\d+$/.test(s) ? `win:${s}` : null;
}

// `ps -o lstart= -o command=`: a fixed five-token start time ("Thu Dec  4 10:00:00 2026"), then the
// command line.
const PS_LINE = /^\s*(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s+(\S.*?)\s*$/;
/** macOS identity from one `ps -o lstart= -o command= -p <pid>` line. */
export function psIdentityFrom(out) {
  const m = PS_LINE.exec(String(out ?? "").split(/\r?\n/)[0] ?? "");
  return m ? `ps:${m[1].replace(/\s+/g, " ")}|${m[2]}` : null;
}

const winStartCmd = (pid) => `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToFileTimeUtc()`;
const psArgs = (pid) => ["-o", "lstart=", "-o", "command=", "-p", String(pid)];

/** Linux identity, synchronous and spawn-free. */
export function linuxIdentity(pid, readFile = readFileSync) {
  try {
    return linuxIdentityFrom(
      readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      readFile(`/proc/${pid}/stat`, "utf8"),
    );
  } catch {
    return null;
  }
}

/** Synchronous identity read (any OS). */
export function readIdentitySync(
  pid,
  { platform = process.platform, readFile = readFileSync, exec = execFileSync } = {},
) {
  if (!okPid(pid)) return null;
  if (platform === "linux") return linuxIdentity(pid, readFile);
  try {
    if (platform === "win32")
      return winIdentityFrom(
        exec("powershell.exe", [...PS_ARGS, winStartCmd(pid)], {
          encoding: "utf8",
          windowsHide: true,
          timeout: 30_000,
        }),
      );
    return psIdentityFrom(
      exec("ps", psArgs(pid), { encoding: "utf8", windowsHide: true, timeout: 10_000 }),
    );
  } catch {
    return null;
  }
}

/**
 * Asynchronous identity read: never blocks the caller (an MCP launcher reads it after the spawn).
 * Its stdout is piped into this process, never inherited, so it cannot reach a stdio protocol.
 */
export function readIdentity(
  pid,
  { platform = process.platform, readFile = readFileSync, execAsync = execFile } = {},
) {
  if (!okPid(pid)) return Promise.resolve(null);
  if (platform === "linux") return Promise.resolve(linuxIdentity(pid, readFile));
  const [file, args, parse] =
    platform === "win32"
      ? ["powershell.exe", [...PS_ARGS, winStartCmd(pid)], winIdentityFrom]
      : ["ps", psArgs(pid), psIdentityFrom];
  return new Promise((resolve) => {
    try {
      execAsync(
        file,
        args,
        // cwd: Node's own install dir (read-only, nothing written there), so a reader that outlives
        // its launcher never pins the project directory on Windows (a later rmdir would hit EBUSY).
        { encoding: "utf8", windowsHide: true, timeout: 30_000, cwd: dirname(process.execPath) },
        (err, stdout) => resolve(err ? null : parse(stdout)),
      );
    } catch {
      resolve(null);
    }
  });
}

/** Is the pid alive? EPERM = exists, not ours to signal. */
export function pidAlive(pid, kill = process.kill.bind(process)) {
  if (!okPid(pid)) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

// Signal the group when the lease says the process leads one, else the pid alone.
function sendSignal(pid, signal, group, kill) {
  for (const target of group ? [-pid, pid] : [pid]) {
    try {
      kill(target, signal);
      return true;
    } catch {
      /* not a group leader any more, or already gone */
    }
  }
  return false;
}

/**
 * POSIX: compare the current identity with `expected`, then signal — in one synchronous call.
 * Linux reads /proc (no spawn); macOS one `ps` read. Nothing between the read and the signal can
 * await. Returns signalled | gone | not-ours | unverifiable.
 */
export function posixSignalIfOurs(
  { pid, identity: expected, group = false },
  signal,
  {
    platform = process.platform,
    readFile = readFileSync,
    exec = execFileSync,
    kill = process.kill.bind(process),
  } = {},
) {
  if (!okPid(pid)) return "gone";
  const now = readIdentitySync(pid, { platform, readFile, exec });
  if (now == null) return pidAlive(pid, kill) ? "unverifiable" : "gone";
  if (!expected) return "unverifiable";
  if (now !== expected) return "not-ours";
  return sendSignal(pid, signal, group, kill) ? "signalled" : "gone";
}

// Get-CimInstance gives a creation time in whole microseconds, cut off; .NET gives the same moment in
// units of 100 ns. So for one and the same process the exact time is 0 to 9 units later, never more.
const CIM_ROUNDING = 9;
const EXIT_WAIT_MS = 5_000;

/**
 * The Windows compare-and-kill script. It opens the root process (the handle pins the pid), compares
 * its start time with `expectedFiletime`, and kills while holding it. A descendant is killed only
 * when its creation time is after the root's (an older "child" is a stranger that inherited a reused
 * parent pid) and its own handle still shows that creation time. Prints one word: `survivors` when the
 * root was killed but part of its tree was not, or could not be seen.
 */
export function winKillScript(pid, expectedFiletime) {
  if (!okPid(pid) || !/^\d+$/.test(String(expectedFiletime))) throw new Error("bad lease identity");
  return [
    "$ErrorActionPreference='Stop';",
    `try { $p = [System.Diagnostics.Process]::GetProcessById(${pid}) } catch { 'gone'; exit 0 }`,
    "try { $null = $p.Handle; $st = $p.StartTime.ToFileTimeUtc() } catch { 'unverifiable'; exit 0 }",
    `if ($st -ne ${expectedFiletime}) { 'not-ours'; exit 0 }`,
    "$all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue);",
    "$left = 0; if (-not $all.Count) { $left = 1 }",
    `$tree = @(); $front = @(${pid});`,
    "while ($front.Count) { $next = @(); foreach ($f in $front) { foreach ($c in $all) {",
    "  if ($c.ParentProcessId -eq $f -and $c.ProcessId -ne $f -and $c.CreationDate -and",
    "      $c.CreationDate.ToFileTimeUtc() -gt $st) { $tree += $c; $next += $c.ProcessId } } }",
    "  $front = $next }",
    "[array]::Reverse($tree); $held = @();",
    "foreach ($c in $tree) {",
    "  try { $d = [System.Diagnostics.Process]::GetProcessById([int]$c.ProcessId) } catch { continue }",
    "  try { $null = $d.Handle; $gap = $d.StartTime.ToFileTimeUtc() - $c.CreationDate.ToFileTimeUtc() }",
    "  catch { try { if (-not $d.HasExited) { $left++ } } catch { $left++ }; continue }",
    `  if ($gap -lt 0 -or $gap -gt ${CIM_ROUNDING}) { continue }`, // the pid is a stranger's now
    "  $held += $d; try { $d.Kill() } catch {} }",
    // Verified above: if the root already exited (its tree went first), that is still our kill.
    "try { $p.Kill() } catch { if (-not $p.HasExited) { 'unverifiable'; exit 0 } }",
    `foreach ($d in $held + $p) { if (-not $d.WaitForExit(${EXIT_WAIT_MS})) { $left++ } }`,
    "if ($left) { 'survivors' } else { 'signalled' }",
  ].join(" ");
}

const WIN_WORDS = ["signalled", "survivors", "gone", "not-ours", "unverifiable"];

/** Windows: run the compare-and-kill script once. Returns one of WIN_WORDS. */
export function winKillIfOurs({ pid, identity: expected }, { exec = execFileSync } = {}) {
  const ft = /^win:(\d+)$/.exec(String(expected ?? ""))?.[1];
  if (!ft) return pidAlive(pid) ? "unverifiable" : "gone";
  try {
    const out = String(
      exec("powershell.exe", [...PS_ARGS, winKillScript(pid, ft)], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 60_000,
      }),
    ).trim();
    const word = out.split(/\r?\n/).pop();
    return WIN_WORDS.includes(word) ? word : "unverifiable";
  } catch {
    return "unverifiable";
  }
}
