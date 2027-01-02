// The attempt manifest: an append-only JSONL log written BEFORE each measurement starts.
// Every attempt counts. An attempt with no terminal line is INCOMPLETE, never dropped;
// a rerun cannot erase an observed stall.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MANIFEST = "attempts.jsonl";

export function manifestPath(sessionDir) {
  return path.join(sessionDir, MANIFEST);
}

function append(sessionDir, rec) {
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.appendFileSync(
    manifestPath(sessionDir),
    `${JSON.stringify({ at: new Date().toISOString(), ...rec })}\n`,
  );
}

/** Record the start of an attempt. Returns its id. */
export function startAttempt(sessionDir, { view, phase, tier, pid = process.pid, ...rest }) {
  const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  append(sessionDir, { id, event: "STARTED", view, phase, tier, pid, ...rest });
  return id;
}

/** status: COMPLETE (with result file) | FAILED (error) | REJECTED (reasons) */
export function endAttempt(sessionDir, id, status, extra = {}) {
  if (!["COMPLETE", "FAILED", "REJECTED"].includes(status)) throw new Error(`bad status ${status}`);
  append(sessionDir, { id, event: status, ...extra });
}

/** Fold the log into one row per attempt. Unterminated attempts become INCOMPLETE. Malformed lines are counted. */
export function readAttempts(sessionDir) {
  let text = "";
  try {
    text = fs.readFileSync(manifestPath(sessionDir), "utf8");
  } catch {
    return { attempts: [], malformed: 0 };
  }
  const byId = new Map();
  let malformed = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      malformed++;
      continue;
    }
    if (r.event === "STARTED") byId.set(r.id, { ...r, status: "INCOMPLETE", startedAt: r.at });
    else if (byId.has(r.id)) {
      const a = byId.get(r.id);
      Object.assign(a, r, { status: r.event, endedAt: r.at, startedAt: a.startedAt });
    } else malformed++;
  }
  return { attempts: [...byId.values()], malformed };
}
