// ATOMIC, RECOVERABLE FIRST-WRITE RESERVATIONS for lesson staging. Staging can run in two hook
// processes at once (a foreground dispatch's PostToolUse and SubagentStop) and snapshots the
// candidates before an await, so each first-time candidate, mark and refusal claims a deterministic
// key by EXCLUSIVE create (`wx`) first; whoever loses is a duplicate. The key is normalized text (the
// claim key, the (edge, mark, id) triple, the refusal fingerprint) — exact-text dedupe, not semantic.
//
// A claim must never ORPHAN its record. It holds `{ pid, at }` while in flight and becomes `done`
// only after the record it guards is persisted (`complete()`); a failure the caller handles
// `release()`s it. A claim that is not done and whose owner process is gone, or that is older than
// STALE_MS, is ABANDONED and reclaimed by the next stager — a crash between claim and write (or a
// Windows EBUSY) loses nothing. The callers' own pre-checks (the candidate snapshot, the marks and
// withheld files) still see a record that WAS written before a crash, so reclaiming never duplicates.

import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { STATE_DIR } from "../paths.mjs";

export const CLAIMS_DIR = `${STATE_DIR}/lesson-claims`;
export const STALE_MS = 10 * 60_000;

export const claimPath = (root, kind, key) =>
  join(root, CLAIMS_DIR, `${kind}-${createHash("sha1").update(`${kind}\n${key}`).digest("hex")}`);

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM"; // it exists, we may not signal it
  }
}

/** True when an existing claim file is abandoned (never completed; owner gone, or stale). */
function abandoned(text, nowMs) {
  let c;
  try {
    c = JSON.parse(text);
  } catch {
    return text.trim() === ""; // an empty legacy/torn claim never completed
  }
  if (c?.done) return false;
  return !alive(c?.pid) || !(nowMs - Number(c?.at) < STALE_MS);
}

/**
 * Claim `kind`/`key`. Returns `{ complete(), release() }`, or null when another stager owns it (in
 * flight in a live process) or already completed it.
 */
export function reserve(root, kind, key, fsLike = nodeFs, { nowMs = Date.now() } = {}) {
  const p = claimPath(root, kind, key);
  fsLike.mkdirSync(join(root, CLAIMS_DIR), { recursive: true });
  const body = JSON.stringify({ pid: process.pid, at: nowMs });
  const take = () => {
    fsLike.writeFileSync(p, body, { flag: "wx" });
    return {
      complete: () => fsLike.writeFileSync(p, JSON.stringify({ done: true, at: Date.now() })),
      release: () => fsLike.rmSync(p, { force: true }),
    };
  };
  try {
    return take();
  } catch (e) {
    if (e?.code !== "EEXIST") throw e;
  }
  let text = "";
  try {
    text = fsLike.readFileSync(p, "utf8");
  } catch {
    return null;
  }
  if (!abandoned(text, nowMs)) return null;
  fsLike.rmSync(p, { force: true }); // reclaim; a concurrent reclaimer loses the `wx` below
  try {
    return take();
  } catch (e) {
    if (e?.code === "EEXIST") return null;
    throw e;
  }
}
