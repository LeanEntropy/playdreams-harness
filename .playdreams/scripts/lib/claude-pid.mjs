// The Claude Code process a hook or the playdreams MCP server runs under. One Claude Code process
// keeps its pid (and its MCP server) across /clear while its session id changes, so the studio
// keys "this session" by that pid. Order: env CLAUDE_PID (Claude Code sets it in hook env; probe
// 2026-11-22, 2.1.330), else — in the MCP server — process.ppid, else a walk up one process-table
// snapshot to the first claude ancestor (Linux /proc, no spawn; macOS one `ps`; Windows one CIM
// query, no shell). null when nothing is found: callers fall back to session keying.

import nodeFs from "node:fs";
import { join } from "node:path";
import { execFileSync } from "./env-child.mjs";

export const MAX_HOPS = 8;

/** A positive integer pid, or null. */
export function asPid(v) {
  const n = typeof v === "number" ? v : /^\d{1,10}$/.test(String(v ?? "")) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Is this process Claude Code: `claude`/`claude.exe`, or node running Claude Code's cli. */
export function isClaude({ name = "", args = "" } = {}) {
  const base = String(name)
    .split(/[\\/]/)
    .at(-1)
    .toLowerCase()
    .replace(/\.exe$/, "");
  if (base === "claude") return true;
  if (base !== "node") return false;
  return /@anthropic-ai[\\/]claude-code|[\\/]claude(?:\.js|\.mjs)?(?:["'\s]|$)/i.test(String(args));
}

/** `ps -ax -o pid=,ppid=,args=` → Map(pid → { ppid, name, args }). */
export function parsePs(text) {
  const t = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const args = m[3].trim();
    t.set(Number(m[1]), { ppid: Number(m[2]), name: args.split(/\s+/)[0] ?? "", args });
  }
  return t;
}

/** Windows CIM lines `<pid>\t<ppid>\t<name>\t<command line>` → the same Map. */
export function parseCim(text) {
  const t = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const [pid, ppid, name = "", ...rest] = line.split("\t");
    if (!/^\d+$/.test(pid ?? "") || !/^\d+$/.test(ppid ?? "")) continue;
    t.set(Number(pid), { ppid: Number(ppid), name: name.trim(), args: rest.join("\t").trim() });
  }
  return t;
}

/** One /proc/<pid>/stat line (+ its cmdline) → { ppid, name, args }, or null. */
export function parseProcStat(stat, cmdline = "") {
  const s = String(stat);
  const close = s.lastIndexOf(")");
  const open = s.indexOf("(");
  if (open < 0 || close < open) return null;
  const ppid = Number(s.slice(close + 2).split(" ")[1]);
  if (!Number.isInteger(ppid)) return null;
  const args = String(cmdline).split("\0").filter(Boolean).join(" ");
  return { ppid, name: args.split(" ")[0] || s.slice(open + 1, close), args };
}

const CIM =
  'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.Name)`t$($_.CommandLine)" }';

/** The process table as a lookup `pid → { ppid, name, args } | undefined`, one snapshot per call. */
export function processTable({
  platform = process.platform,
  fs = nodeFs,
  exec = execFileSync,
} = {}) {
  const run = (file, args) =>
    exec(file, args, {
      encoding: "utf8",
      timeout: 5_000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
  if (platform === "linux") {
    return (pid) => {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
        let cmd = "";
        try {
          cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
        } catch {
          /* kernel thread or gone */
        }
        return parseProcStat(stat, cmd) ?? undefined;
      } catch {
        return undefined;
      }
    };
  }
  let map;
  try {
    map =
      platform === "win32"
        ? parseCim(run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", CIM]))
        : parsePs(run("ps", ["-ax", "-o", "pid=,ppid=,args="]));
  } catch {
    map = new Map();
  }
  return (pid) => map.get(pid);
}

/** Walk up from `start` to the first Claude Code process, at most MAX_HOPS steps. → pid | null. */
export function walkToClaude(lookup, start) {
  let pid = asPid(start);
  for (let hop = 0; pid && hop < MAX_HOPS; hop++) {
    const row = lookup(pid);
    if (!row) return null;
    if (isClaude(row)) return pid;
    pid = asPid(row.ppid);
  }
  return null;
}

/**
 * Was the Claude Code process `pid` started under ANOTHER Claude Code process — a nested `claude -p`
 * run from a tool call, whose "typed" prompt is the agent's text? Claude parents DIRECTLY above `pid`
 * are the same install's launcher (shim → cli, or the desktop app), not nesting: nesting is a claude
 * ancestor reached THROUGH a shell (a Bash/PowerShell tool call always runs one). false when the
 * table has no row for `pid` (it cannot tell).
 */
export function nestedUnderClaude(lookup, pid, maxHops = 32) {
  let row = lookup(asPid(pid));
  let hops = 0;
  let shell = false;
  while (row && hops++ < maxHops) {
    row = lookup(asPid(row.ppid));
    if (!row) return false;
    if (isClaude(row)) {
      if (shell) return true;
    } else if (SHELL_NAME.test(String(row.name).split(/[\\/]/).at(-1))) shell = true;
  }
  return false;
}
const SHELL_NAME = /^(?:bash|sh|zsh|dash|ksh|fish|pwsh|powershell|cmd)(?:\.exe)?$/i;

/**
 * The Claude Code pid. `server: true` (the MCP server, whose parent IS Claude Code) uses ppid
 * when CLAUDE_PID is absent; a hook walks, caching the answer per hook parent in `cacheDir`
 * (`ppid-<ppid>.json`) when given. `table` is injectable (processTable's lookup).
 */
export function claudePidOf({
  env = process.env,
  ppid = process.ppid,
  server = false,
  walk = true,
  cacheDir = null,
  isAlive = () => true,
  table = () => processTable(),
  fs = nodeFs,
} = {}) {
  const fromEnv = asPid(env?.CLAUDE_PID);
  if (fromEnv) return fromEnv;
  if (server) return asPid(ppid);
  if (!walk) return null;
  const cache = cacheDir ? join(cacheDir, `ppid-${asPid(ppid)}.json`) : null;
  if (cache) {
    try {
      const hit = asPid(JSON.parse(fs.readFileSync(cache, "utf8"))?.claudePid);
      if (hit && isAlive(hit)) return hit;
    } catch {
      /* no cache yet */
    }
  }
  let found = null;
  try {
    found = walkToClaude(table(), ppid);
  } catch {
    return null;
  }
  if (found && cache) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(cache, JSON.stringify({ claudePid: found }));
    } catch {
      /* best effort */
    }
  }
  return found;
}
