// The permission mode a Claude Code session runs in, as its own hooks report it (`permission_mode`
// in the hook payload). A script cannot see another session's mode, so the SessionStart hook
// (hooks/studio-session.mjs, every profile) and the UserPromptSubmit hook (prompt-record, which sees a
// mid-session Shift+Tab; not on the web track) record it per Claude Code process. studio_jen_open
// reads the caller's record to start Jen in a matching, never stronger-than-allowed, mode.
//
// Record: <studio home>/.playdreams/var/state/studio/perm/claude-<pid>.json { mode, at, source }.
// A record written before the live process with that pid started (pid reuse) is stale: the read
// compares `at` with the process start time from its identity (lib/proc-identity.mjs). Builtins only.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STUDIO_DIR_REL, studioHomeOf } from "./studio-host-live.mjs";

export const PERM_REL = `${STUDIO_DIR_REL}/perm`;
const MODE_RE = /^[A-Za-z]{1,32}$/;
const okPid = (p) => Number.isSafeInteger(p) && p > 0;
const fileOf = (root, pid) => join(studioHomeOf(root), PERM_REL, `claude-${pid}.json`);

/**
 * Record `mode` for Claude Code process `claudePid` (null keeps the recorded mode and only refreshes
 * the stamp). → true on success. Never throws.
 */
export function recordMode(root, claudePid, mode, { source = "hook", now = Date.now } = {}) {
  try {
    if (!okPid(claudePid)) return false;
    const file = fileOf(root, claudePid);
    if (mode == null) {
      try {
        mode = JSON.parse(readFileSync(file, "utf8"))?.mode ?? "unknown";
      } catch {
        mode = "unknown";
      }
    }
    if (typeof mode !== "string" || !MODE_RE.test(mode)) return false;
    mkdirSync(join(file, ".."), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ mode, at: new Date(now()).toISOString(), source }));
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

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

/**
 * The recorded mode of `claudePid` → { mode, at, source, stale } or null. `identity` (optional) is the
 * live process's identity: a record older than its start (minus 2 s for clock granularity) is stale.
 */
export function readMode(root, claudePid, { identity = null, btimeMs = null } = {}) {
  try {
    if (!okPid(claudePid)) return null;
    const r = JSON.parse(readFileSync(fileOf(root, claudePid), "utf8"));
    if (!r || typeof r.mode !== "string" || !MODE_RE.test(r.mode)) return null;
    const at = Date.parse(r.at);
    const start = identity ? startMsOf(identity, { btimeMs }) : null;
    const stale = !Number.isFinite(at) || (start != null && at < start - 2000);
    return { mode: r.mode, at: r.at, source: r.source ?? "hook", stale };
  } catch {
    return null;
  }
}

/** ms of the newest user prompt prompt-record stamped for `claudePid`, else null (clears peer taint). */
export function promptAt(root, claudePid) {
  const r = readMode(root, claudePid);
  return r?.source === "prompt" && !r.stale ? Date.parse(r.at) : null;
}

/** Claude Code's --permission-mode values the harness passes. */
export const LAUNCH_MODES = Object.freeze(["default", "acceptEdits", "plan", "bypassPermissions"]);

/**
 * The mode Jen starts with → { mode, source, reason?, refused? }. `cfg` is studio.jen
 * ({ permissionMode, allowBypass }); `recorded` is readMode()'s answer for the caller (or null).
 * Never bypass unless allowBypass is true; an explicit "bypass" without it is refused.
 */
export function launchMode(cfg = {}, recorded = null) {
  const want = typeof cfg.permissionMode === "string" ? cfg.permissionMode : "match";
  const allow = cfg.allowBypass === true;
  if (want === "bypass") {
    if (!allow)
      return {
        refused: true,
        reason:
          'studio.jen.permissionMode "bypass" needs studio.jen.allowBypass: true in .playdreams/config.json',
      };
    return { mode: "bypassPermissions", source: "config" };
  }
  if (want === "default" || want === "acceptEdits" || want === "plan")
    return { mode: want, source: "config" };
  // match
  if (!recorded || recorded.stale)
    return {
      mode: "default",
      source: "match",
      reason: recorded ? "the caller's record is stale" : "no recorded mode for the caller",
    };
  const m = recorded.mode;
  if (m === "acceptEdits") return { mode: "acceptEdits", source: "match" };
  if (m === "bypassPermissions") {
    if (allow) return { mode: "bypassPermissions", source: "match" };
    return {
      mode: "acceptEdits",
      source: "match",
      reason:
        "the caller runs in bypass; Jen gets acceptEdits (set studio.jen.allowBypass: true to match bypass)",
    };
  }
  if (m === "default") return { mode: "default", source: "match" };
  return { mode: "default", source: "match", reason: `the caller's mode "${m}" is not mirrored` };
}
