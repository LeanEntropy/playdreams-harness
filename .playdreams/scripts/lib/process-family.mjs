// process-family — a process, everything it started, and whether they still work. A build starts others
// (Godot -> Gradle -> a Gradle daemon), and some outlive the one that started them, so every member seen is
// remembered. A process counts only with the start time it was seen with: an ID that went to another
// program is never ours, and never ended.
import { basename } from "node:path";
import { execFile } from "./env-child.mjs";
import { systemTool } from "./windows-tools.mjs";

const WINDOWS_LIST =
  "Get-CimInstance Win32_Process | Where-Object { $_.CreationDate } | ForEach-Object { '{0} {1} {2} {3} {4}' -f $_.ProcessId, $_.ParentProcessId, [long](($_.KernelModeTime + $_.UserModeTime) / 10000), $_.CreationDate.ToFileTimeUtc(), $_.Name }";

/** "[days-][hours:]minutes:seconds" of `ps` in milliseconds. */
export function psTime(text) {
  const [, days = 0, rest] = /^(?:(\d+)-)?(.*)$/.exec(text);
  const seconds = rest.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return (Number(days) * 86_400 + seconds) * 1000;
}

const rowOf = (pid, ppid, cpu, born, name) => ({
  pid: Number(pid),
  ppid: Number(ppid),
  cpu,
  born,
  name,
});

export function parseWindows(text) {
  return [...String(text).matchAll(/^(\d+) (\d+) (\d+) (\d+) (.*?)\r?$/gm)].map((m) =>
    rowOf(m[1], m[2], Number(m[3]), Number(m[4]), m[5]),
  );
}

export function parsePs(text) {
  const line =
    /^\s*(\d+)\s+(\d+)\s+([\d:.-]+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*?)\s*$/gm;
  return [...String(text).matchAll(line)].map((m) =>
    rowOf(m[1], m[2], psTime(m[3]), Date.parse(m[4]), basename(m[5])),
  );
}

/** Every process of this computer: [{ pid, ppid, cpu (ms), born, name }]. [] when they can't be read. */
export function processTable({ platform = process.platform } = {}) {
  return new Promise((resolve) => {
    try {
      const win = platform === "win32";
      const tool = win ? systemTool("powershell") : { file: "ps", options: {} };
      const args = win
        ? ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LIST]
        : ["-axo", "pid=,ppid=,time=,lstart=,comm="];
      const options = { ...tool.options, encoding: "utf8", timeout: 30_000, maxBuffer: 1 << 24 };
      if (!win) options.env = { ...process.env, LC_ALL: "C" };
      execFile(tool.file, args, options, (error, out) =>
        resolve(error ? [] : (win ? parseWindows : parsePs)(out)),
      );
    } catch {
      resolve([]);
    }
  });
}

const JAVA = /^javaw?(\.exe)?$/i;

/** Follow the process `pid`. Every call takes a new reading of processTable(). */
export function processFamily(pid) {
  const seen = new Map(); // pid -> the start time it had
  let before = null;

  function live(table) {
    const now = new Map(table.map((row) => [row.pid, row]));
    if (!seen.size && now.has(pid)) seen.set(pid, now.get(pid).born);
    const isOurs = (row) => {
      const born = seen.get(row.ppid);
      const parent = now.get(row.ppid);
      return born !== undefined && row.born >= born && (!parent || parent.born === born);
    };
    for (let grew = true; grew; ) {
      grew = false;
      for (const row of table)
        if (seen.get(row.pid) !== row.born && row.pid !== process.pid && isOurs(row)) {
          seen.set(row.pid, row.born);
          grew = true;
        }
    }
    return table.filter((row) => seen.get(row.pid) === row.born);
  }

  return {
    /** The members that run now. */
    live,
    /** Did they work since the last call? null: it can't be told. */
    working(table) {
      if (!table.length) return null;
      const ours = live(table);
      // A Gradle daemon left by an earlier build does the work of this one, and is not its child.
      const java = ours.some((r) => JAVA.test(r.name))
        ? table.filter((r) => JAVA.test(r.name))
        : [];
      const cpu = new Map([...ours, ...java].map((r) => [`${r.pid} ${r.born}`, r.cpu]));
      const last = before;
      before = { at: Date.now(), cpu };
      if (!last) return null;
      let used = 0;
      for (const [key, ms] of cpu) used += ms - (last.cpu.get(key) ?? 0);
      return used > (before.at - last.at) * 0.05; // an idle program uses a little too
    },
  };
}
