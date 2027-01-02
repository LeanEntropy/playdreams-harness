// The local half of telemetry-sync.mjs: reading the append-only streams and the per-stream cursor
// (the count of lines already sent). Logs are append-only, so counts are monotonic; the insight
// queue is the one stream that gets compacted, after which its cursor resets to 0.
//
// TWO ROOTS. The per-checkout streams (telemetry, costs, runs, companion) are written module-
// relative by hooks, so a linked worktree's are its own and sync at the cwd (`root`). The insight
// queue is written at the MAIN checkout, so its cursor lives there (`queueRoot`).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { resolveRead, TELEMETRY_CURSOR } from "../paths.mjs";

// Every append-only source we sync, in cursor order. An older harness also kept a `knowledge` count
// in the file; it is carried along unread.
export const CURSOR_KEYS = [
  "telemetry",
  "insights",
  "costs",
  "runs",
  "decisions",
  "replies",
  "studio",
];
// A stream whose rows ride another stream's payload array: the studio ledger's charges ARE cost
// rows (lib/telemetry-studio.mjs), so the collector stores them beside the cost ledger's.
export const PAYLOAD_KEY = { studio: "costs" };
const ZERO = Object.fromEntries(CURSOR_KEYS.map((k) => [k, 0]));

const parse = (l) => {
  try {
    return JSON.parse(l);
  } catch {
    return null;
  }
};

// The lines of `p` from line `from` on, read ONCE: `end` (the next cursor) comes from the same
// read as the rows, so a line appended mid-upload is neither skipped nor sent twice. Only
// newline-terminated lines count — a half-written last line waits for the next flush.
export function readStream(p, from = 0) {
  const path = resolveRead(p);
  if (!nodeFs.existsSync(path)) return { rows: [], end: 0 };
  const text = nodeFs.readFileSync(path, "utf8");
  const lines = text
    .slice(0, text.lastIndexOf("\n") + 1)
    .split("\n")
    .filter(Boolean);
  const rows = [];
  for (let i = from; i < lines.length; i++) {
    const rec = parse(lines[i]);
    if (rec) rows.push({ lineNo: i, rec });
  }
  return { rows, end: lines.length };
}

const readCursorFile = (root) => {
  const p = nodePath.join(root, TELEMETRY_CURSOR);
  if (!nodeFs.existsSync(p)) return {};
  try {
    return JSON.parse(nodeFs.readFileSync(p, "utf8"));
  } catch {
    return {};
  }
};
const sameRoot = (a, b) => nodePath.resolve(a).toLowerCase() === nodePath.resolve(b).toLowerCase();

// The `insights` key lives in <queueRoot>'s cursor file; the others in <root>'s.
export function readCursor(root = ".", { queueRoot = root } = {}) {
  const cur = { ...ZERO, ...readCursorFile(root) };
  if (sameRoot(root, queueRoot)) return cur;
  const { insights = 0 } = readCursorFile(queueRoot);
  return { ...cur, insights };
}
export function writeCursor(cur, root = ".", { queueRoot = root } = {}) {
  if (sameRoot(root, queueRoot)) {
    nodeFs.writeFileSync(nodePath.join(root, TELEMETRY_CURSOR), JSON.stringify(cur));
    return;
  }
  const { insights, ...streams } = cur;
  const rootCur = { ...readCursorFile(root), ...streams };
  delete rootCur.insights; // a worktree keeps no cursor into a queue it does not own
  nodeFs.writeFileSync(nodePath.join(root, TELEMETRY_CURSOR), JSON.stringify(rootCur));
  const queueCur = { ...readCursorFile(queueRoot), insights };
  nodeFs.writeFileSync(nodePath.join(queueRoot, TELEMETRY_CURSOR), JSON.stringify(queueCur));
}
