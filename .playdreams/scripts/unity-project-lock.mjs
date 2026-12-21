// Is THIS Unity project already open? Per-project lock detection for the editor-closed compile
// check (unity-batch-compile.mjs). NEVER "is any Unity running" — a second editor on another
// project, or another batch build, must not block this one. Checks, in order:
//   1. Library/EditorInstance.json under the target project, and whether its process_id is alive
//   2. process command lines whose -projectPath resolves to the target project
// (3 — the batch run's own "another Unity instance" log line — is evaluated by the caller.)
// Every external read is injectable so tests never touch real processes.
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "./lib/env-child.mjs";

const pathFor = (platform) => (platform === "win32" ? path.win32 : path.posix);

/** Signal 0 probes a pid without touching it; EPERM means it exists but is not ours. */
export function pidAlive(pid, kill = process.kill) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

/** Canonical form for comparing project paths: resolved, no trailing separator, case-folded
 *  where the default filesystem is case-insensitive (Windows, macOS). */
export function canonicalProject(p, platform = process.platform) {
  const P = pathFor(platform);
  let out = P.resolve(p);
  if (platform === process.platform) {
    try {
      out = realpathSync.native(out);
    } catch {
      /* path need not exist (another box's project, tests) */
    }
  }
  out = out.replace(/[\\/]+$/, "") || out;
  if (platform === "win32") out = out.replace(/\//g, "\\");
  return platform === "win32" || platform === "darwin" ? out.toLowerCase() : out;
}

export function sameProject(a, b, platform = process.platform) {
  return canonicalProject(a, platform) === canonicalProject(b, platform);
}

/** The value of -projectPath (any case) in a command line: quoted, or unquoted up to the next
 *  ` -flag` (ps prints argv joined by spaces, so an unquoted path may contain spaces). */
export function extractProjectPath(command) {
  const m = /(?:^|\s)-projectpath\s+(?:"([^"]+)"|'([^']+)'|(\S.*?)(?=\s+-[A-Za-z]|\s*$))/i.exec(
    String(command ?? ""),
  );
  return m ? (m[1] ?? m[2] ?? m[3]).trim() : null;
}

/** 1 — Library/EditorInstance.json. Unity writes it on open and deletes it on a clean close; a
 *  file left by a crash names a dead pid, which is NOT a lock. */
export function editorInstanceLock(
  projectPath,
  {
    readFile = (f) => readFileSync(f, "utf8"),
    isAlive = pidAlive,
    platform = process.platform,
  } = {},
) {
  const file = pathFor(platform).join(projectPath, "Library", "EditorInstance.json");
  let data;
  try {
    data = JSON.parse(readFile(file));
  } catch {
    return null; // absent or unreadable -> no evidence either way
  }
  const pid = Number(data?.process_id);
  if (!Number.isInteger(pid)) return null;
  return { locked: isAlive(pid), pid, file };
}

/** Parse a process listing into [{pid, command}].
 *  win32: Get-CimInstance JSON (object or array) or WMIC /format:csv; others: `ps -Ao pid,command`. */
export function parseProcessList(text, platform = process.platform) {
  const s = String(text ?? "").trim();
  if (!s) return [];
  if (platform === "win32") {
    if (s.startsWith("{") || s.startsWith("[")) {
      let rows;
      try {
        rows = JSON.parse(s);
      } catch {
        return [];
      }
      return (Array.isArray(rows) ? rows : [rows])
        .filter((r) => r && typeof r.CommandLine === "string" && r.CommandLine)
        .map((r) => ({ pid: Number(r.ProcessId), command: r.CommandLine }));
    }
    // WMIC csv: Node,CommandLine,ProcessId — the command line may itself contain commas.
    const out = [];
    for (const line of s.split(/\r?\n/)) {
      const m = /^[^,]*,(.*),(\d+)\s*$/.exec(line);
      if (m?.[1]) out.push({ pid: Number(m[2]), command: m[1] });
    }
    return out;
  }
  const out = [];
  for (const line of s.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), command: m[2] });
  }
  return out;
}

/** List processes with their command lines. No shell; a platform branch with a WMIC fallback. */
export function listProcesses({ platform = process.platform, exec = execFileSync } = {}) {
  const run = (bin, args) =>
    exec(bin, args, { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (platform === "win32") {
    try {
      const ps =
        "Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
      return parseProcessList(
        run("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps]),
        platform,
      );
    } catch {
      return parseProcessList(
        run("wmic", ["process", "get", "ProcessId,CommandLine", "/format:csv"]),
        platform,
      );
    }
  }
  return parseProcessList(run("ps", ["-Ao", "pid,command"]), platform);
}

/** 2 — a Unity process whose -projectPath resolves to the target. Any other project is ignored. */
export function processLock(
  projectPath,
  processes,
  platform = process.platform,
  selfPid = process.pid,
) {
  for (const p of processes ?? []) {
    if (p.pid === selfPid || !/unity/i.test(p.command)) continue;
    const pp = extractProjectPath(p.command);
    if (pp && sameProject(pp, projectPath, platform)) return { pid: p.pid, command: p.command };
  }
  return null;
}

/** Steps 1 then 2. Returns { blocked, reason?, source?, pid? }. A process listing that cannot be
 *  read is not a lock — the batch run's own log (step 3) is the authoritative fallback. */
export function detectProjectLock(projectPath, deps = {}) {
  const platform = deps.platform ?? process.platform;
  const inst = editorInstanceLock(projectPath, { ...deps, platform });
  if (inst?.locked)
    return {
      blocked: true,
      reason: "editor open on this project",
      source: "EditorInstance.json",
      pid: inst.pid,
    };
  let procs = [];
  try {
    procs = (deps.listProcesses ?? (() => listProcesses({ platform })))();
  } catch {
    procs = [];
  }
  const hit = processLock(projectPath, procs, platform, deps.selfPid);
  if (hit)
    return {
      blocked: true,
      reason: "editor open on this project",
      source: "process-list",
      pid: hit.pid,
    };
  return { blocked: false };
}
