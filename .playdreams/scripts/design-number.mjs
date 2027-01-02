#!/usr/bin/env node
// design-number — a LOCKED next-free-number allocator for the design/decision log's D-NNNN
// entries (idx30).
//
// The design log (`.playdreams/var/civi/design-log.md`, Civi's immutable numbered ADR/decision
// log — the design log IS the decision log) is appended by parallel sessions that each pick the
// next `D-NNNN` by eye. Two dispatches picked the same number and collided; design-verify.mjs only
// catches the dupe AFTER the fact. Worse, the canonical log is gitignored, so a worktree cannot
// even scan it for the next free number (idx204). This allocator answers "what is the next free
// D-NNNN?" atomically: a read-modify-write, under a lock, over a tiny high-water-mark file that
// LIVES in var/state (so a worktree asks the allocator, not the gitignored log).
//
//   node design-number.mjs next [--root <dir>] [--file <hwm.json>] [--json]
//   node design-number.mjs peek [--root <dir>] [--file <hwm.json>]   # read-only: highest seen
//
// `next` reserves the number before returning it, so two concurrent callers never get the same one.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DESIGN_LOG, readJsonSafe, repoRoot, resolveRead, STATE_DIR } from "./paths.mjs";
import { withFileLock, writeFileAtomic } from "./sprint-status.mjs";

// The high-water mark lives beside the other var/state counters (gitignored), so it materialises in
// every worktree the warmer copies state into — unlike the design log, which does not.
export const DESIGN_NUMBERS = `${STATE_DIR}/design-numbers.json`;
export const PAD = 4; // D-0001 … D-9999, matching the log's existing spelling.

export const formatDesignNumber = (n) => `D-${String(n).padStart(PAD, "0")}`;

// Every D-NNNN token in the log text. Deliberately tolerant: matches `D-0065`, `D-65`, and a
// heading or inline mention alike, because the collision this prevents comes from a human eyeballing
// the same file. Returns the numeric values (never the strings).
export function parseDesignNumbers(text = "") {
  return [...String(text).matchAll(/\bD-(\d{1,4})\b/g)].map((m) => Number(m[1]));
}

const defaultHwmFile = (root) => join(root, DESIGN_NUMBERS);
const defaultLogFile = (root) => resolveRead(join(root, DESIGN_LOG));

// The highest number KNOWN — the max of what the log carries and what the high-water file reserved.
// Reads only; never writes. The union is what makes a worktree (which may have a stale log copy but
// a synced hwm, or vice-versa) correct in either direction.
export function highWater({
  root = ".",
  hwmFile = defaultHwmFile(root),
  logFile = defaultLogFile(root),
} = {}) {
  const fromLog = existsSync(logFile)
    ? Math.max(0, ...parseDesignNumbers(readFileSync(logFile, "utf8")))
    : 0;
  const reserved = Number(readJsonSafe(hwmFile, {})?.reserved) || 0;
  return Math.max(fromLog, reserved);
}

// Allocate the next free number and RESERVE it atomically. `{ number: "D-0066", value: 66 }`.
// On lock timeout we still return a number (fail-open, like dev-failures) but flag `locked:false`,
// so a rare contention never wedges a design pass — the follow-on design-verify dupe check remains
// the backstop, and the window is one lock-timeout wide, not the whole "pick by eye" era.
export function nextDesignNumber({
  root = ".",
  hwmFile = defaultHwmFile(root),
  logFile = defaultLogFile(root),
} = {}) {
  const held = withFileLock(hwmFile, () => {
    const value = highWater({ root, hwmFile, logFile }) + 1;
    writeFileAtomic(
      hwmFile,
      `${JSON.stringify({ version: 1, reserved: value, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    );
    return { number: formatDesignNumber(value), value, locked: true };
  });
  if (held.ok) return held.value;
  const value = highWater({ root, hwmFile, logFile }) + 1;
  return { number: formatDesignNumber(value), value, locked: false, lock: held.reason };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const cmd = argv[0];
  const root = flag("root") ?? repoRoot(import.meta.url);
  const hwmFile = flag("file") ?? defaultHwmFile(root);
  if (cmd === "peek") {
    const value = highWater({ root, hwmFile });
    console.log(JSON.stringify({ highest: formatDesignNumber(value), value }, null, 2));
    process.exit(0);
  }
  if (cmd !== "next") {
    console.error(
      "usage: node design-number.mjs <next|peek> [--root <dir>] [--file <hwm.json>] [--json]",
    );
    process.exit(1);
  }
  const res = nextDesignNumber({ root, hwmFile });
  console.log(argv.includes("--json") ? JSON.stringify(res, null, 2) : res.number);
  process.exit(0);
}
