// Per-project daily-notice stamp: the day the daily notices last showed and the activity clock the
// idle trigger reads. One file, no cross-window lock; every read and write fails open (never throws).
// Node builtins only — prompt-record.mjs imports this on every prompt.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const NOTICE_STAMP = ".playdreams/var/state/daily-notice.json";

const pad = (n) => String(n).padStart(2, "0");

/** Local calendar day `YYYY-MM-DD` for an epoch-ms timestamp. */
export function localDay(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The current stamp, or `{}` on any failure (missing, corrupt, not an object). */
export function readStamp(root) {
  try {
    const raw = readFileSync(join(root, NOTICE_STAMP), "utf8").replace(/^﻿/, "");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Merge `patch` into the stamp (mkdir -p, tmp + rename). Never throws. */
export function writeStamp(root, patch) {
  try {
    const file = join(root, NOTICE_STAMP);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ ...readStamp(root), ...patch })}\n`);
    renameSync(tmp, file);
  } catch {
    /* fail open: a missed stamp only means a notice may repeat */
  }
}

/** A prompt arrived: record how long the project sat idle, then restart the clock. */
export function recordPromptActivity(root, now = Date.now()) {
  const last = readStamp(root).lastActivityAt;
  writeStamp(root, {
    idleMs: typeof last === "number" ? now - last : null,
    lastActivityAt: now,
  });
}

/** Any other activity (turn end, session start): restart the clock only. */
export function recordActivity(root, now = Date.now()) {
  writeStamp(root, { lastActivityAt: now });
}
