// When a process started, from its identity (proc-identity.mjs).
import { readFileSync } from "node:fs";

/**
 * The process start time (ms since epoch) from a proc-identity string, or null when unknown.
 * win:<FILETIME> exactly; ps:<lstart>|cmd (local time, second resolution); linux:<boot>:<ticks> needs
 * the boot time (`btimeMs`) and assumes 100 ticks per second.
 */
export function startMsOf(identity, { btimeMs = null } = {}) {
  const s = String(identity ?? "");
  const win = /^win:(\d+)$/.exec(s);
  if (win) return Math.floor(Number(win[1]) / 10_000) - 11_644_473_600_000;
  const ps = /^ps:([^|]+)\|/.exec(s);
  if (ps) {
    const t = Date.parse(ps[1]);
    return Number.isFinite(t) ? t : null;
  }
  const lin = /^linux:[^:]+:(\d+)$/.exec(s);
  if (lin && Number.isFinite(btimeMs)) return btimeMs + Number(lin[1]) * 10;
  return null;
}

/** Linux boot time in ms from /proc/stat, or null. */
export function linuxBtimeMs(readFile = readFileSync) {
  try {
    const m = /^btime\s+(\d+)/m.exec(readFile("/proc/stat", "utf8"));
    return m ? Number(m[1]) * 1000 : null;
  } catch {
    return null;
  }
}
