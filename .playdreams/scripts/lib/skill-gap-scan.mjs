// skill-gap-scan — the skill-gap check, run unprompted at Stop. It costs nothing on most turns: it
// scans at most once per session, and only when the telemetry log grew since the last scan. A new gap
// becomes one `[skills]` offer line, delivered through the Stop channel (which records it).
// FAIL-OPEN by construction: every throw is caught and means "no scan, no line"; the cursor is
// written only after a scan finishes, so a crashed scan is retried by the next session.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { TELEMETRY_LOG } from "../paths.mjs";
import { detect, propose } from "../skill-gap-detect.mjs";
import { deliverOffers } from "./skill-offer-state.mjs";

export const SCAN_CURSOR = ".playdreams/var/lessons/gap-scan.json";

/** Scan when nothing was scanned yet, or a NEW session sees a log that changed since the last scan. */
export function shouldScan(cursor, size, session) {
  if (!cursor || typeof cursor !== "object") return true;
  if (cursor.session === session) return false;
  return cursor.size !== size;
}

function readCursor(path, fsLike) {
  try {
    return fsLike.existsSync(path) ? JSON.parse(fsLike.readFileSync(path, "utf8")) : null;
  } catch {
    return null; // unreadable: scan again, the cursor is rewritten after it
  }
}

const defaultSizeOf = (root, fsLike) => {
  try {
    return fsLike.statSync(join(root, TELEMETRY_LOG)).size;
  } catch {
    return null; // no log: nothing to scan
  }
};

const NONE = { ran: false, proposed: [], line: "" };

/** The Stop-time gap scan. `{ran, proposed: <gap ids>, line}`; never throws. */
export function onStopGapScan(
  payload,
  {
    root = ".",
    fsLike = nodeFs,
    now = () => new Date().toISOString(),
    detectFn = detect,
    proposeFn = propose,
    sizeOf = (r) => defaultSizeOf(r, fsLike),
  } = {},
) {
  try {
    const session = String(payload?.session_id ?? "");
    const size = sizeOf(root);
    if (size === null || size === undefined) return NONE;
    const cursorPath = join(root, SCAN_CURSOR);
    if (!shouldScan(readCursor(cursorPath, fsLike), size, session)) return NONE;
    const r = detectFn(root, { fsLike });
    const emitted = r?.proposals?.length ? (proposeFn(root, r, { now }) ?? []) : [];
    fsLike.mkdirSync(dirname(cursorPath), { recursive: true });
    fsLike.writeFileSync(cursorPath, `${JSON.stringify({ size, session, at: now() })}\n`);
    const line = emitted.length
      ? deliverOffers(root, emitted, "stop", { fsLike, now }).join("\n")
      : "";
    return { ran: true, proposed: emitted.map((c) => c.id), line };
  } catch {
    return NONE;
  }
}
