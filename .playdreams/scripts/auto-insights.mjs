// Insights filed BY CODE (plan 3.7): they stop depending on an agent choosing to file them.
// Two producers, both inside hook processes that already run (no new hook entry):
//   observeBypass   — PreToolUse(Bash|PowerShell) via pretool-dispatch: a paid generation API
//                     reached from outside the harness -> one `tool-gap` insight (bypass-rules.mjs).
//   fileSubagentInsights — SubagentStop via ownership-grant.mjs: the `insight:` lines a subagent
//                     surfaced in its final message are filed, deduped by fingerprint.
// Dedupe is two-level: a per-session seen-set (so a repeat costs one small read, no git spawn), and
// appendInsight's own fingerprint check against the active + processed queue.
// Subagent text is UNTRUSTED DATA: length-capped, control characters stripped, never executed,
// never interpreted beyond the one line shape below.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { BYPASS_SUGGESTION, bypassObservation, detectBypass } from "./bypass-rules.mjs";
import { appendInsight, CATEGORIES } from "./harness-insights.mjs";
import { fingerprintInsight } from "./insights-lifecycle.mjs";
import { STATE_DIR } from "./paths.mjs";

export const SEEN_FILE = `${STATE_DIR}/auto-insights-seen.json`;
const SEEN_CAP = 200;
export const MESSAGE_SCAN_CAP = 64 * 1024; // chars of a subagent message ever looked at
export const MAX_PER_MESSAGE = 5;
export const OBSERVATION_CAP = 300;

export const insightRoot = (payload) =>
  process.env.HARNESS_PROJECT_DIR || payload?.cwd || process.cwd();

function readSeen(root, sessionId) {
  try {
    const j = JSON.parse(nodeFs.readFileSync(nodePath.join(root, SEEN_FILE), "utf8"));
    if (j?.sessionId === sessionId && Array.isArray(j.fps)) return j.fps;
  } catch {
    /* none yet */
  }
  return [];
}
function writeSeen(root, sessionId, fps) {
  const p = nodePath.join(root, SEEN_FILE);
  nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
  nodeFs.writeFileSync(p, JSON.stringify({ sessionId, fps: fps.slice(-SEEN_CAP) }));
}

/**
 * File each insight at most once per session (and once per queue, via appendInsight). Returns the
 * entries actually appended. Writes nothing when every candidate was already seen.
 */
export function fileOnce(recs, { root, sessionId = "" }) {
  if (!recs.length) return [];
  const sid = String(sessionId || "no-session");
  const seen = readSeen(root, sid);
  const fresh = recs.filter((r) => !seen.includes(fingerprintInsight(r.category, r.observation)));
  if (!fresh.length) return [];
  const filed = [];
  for (const r of fresh) {
    seen.push(fingerprintInsight(r.category, r.observation));
    try {
      const e = appendInsight(r, { root });
      if (!e.skipped) filed.push(e);
    } catch {
      /* an invalid record is dropped, never fatal */
    }
  }
  writeSeen(root, sid, seen);
  return filed;
}

// PreToolUse core. Always allows; the filing is a side effect on a match only.
export function observeBypass(payload, { root = insightRoot(payload) } = {}) {
  if (!["Bash", "PowerShell"].includes(payload?.tool_name)) return { block: false };
  const hits = detectBypass(payload?.tool_input?.command, { cwd: payload?.cwd || root });
  if (!hits.length) return { block: false };
  const recs = hits.map((h) => ({
    category: "tool-gap",
    observation: bypassObservation(h),
    suggestion: BYPASS_SUGGESTION,
    severity: "minor",
  }));
  return { block: false, filed: fileOnce(recs, { root, sessionId: payload?.session_id }) };
}

// `insight: [category] text` (the persona/wrapper return convention), optionally bulleted or
// backticked. An unknown or missing category files as `friction`.
const LINE_RE = /^[\s>*-]*`?insight:\s*(?:\[([\w-]{1,32})\]\s*)?(.+?)`?\s*$/i;
// C0/C1 control characters (tab and newline included — an observation is one line) -> space.
const CONTROL_RE = /\p{Cc}/gu;
const clean = (s, n) => String(s).replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim().slice(0, n);

export function parseInsightLines(text) {
  if (typeof text !== "string" || !text) return [];
  const out = [];
  const seen = new Set();
  for (const raw of text.slice(0, MESSAGE_SCAN_CAP).split(/\r?\n/)) {
    const m = LINE_RE.exec(raw);
    if (!m) continue;
    const cat = (m[1] ?? "").toLowerCase();
    const category = CATEGORIES.includes(cat) ? cat : "friction";
    const observation = clean(m[2], OBSERVATION_CAP);
    if (observation.length < 8) continue;
    const fp = fingerprintInsight(category, observation);
    if (seen.has(fp)) continue;
    seen.add(fp);
    out.push({ category, observation, severity: "info" });
    if (out.length >= MAX_PER_MESSAGE) break;
  }
  return out;
}

// The subagent's final assistant text: the payload field when the runtime provides it, else the
// last assistant text in the subagent's own transcript (only its tail is read).
const TAIL_BYTES = 256 * 1024;
export function finalMessageOf(payload, fsLike = nodeFs) {
  if (typeof payload?.last_assistant_message === "string") return payload.last_assistant_message;
  const tp = payload?.agent_transcript_path;
  if (typeof tp !== "string" || !tp) return "";
  try {
    const size = fsLike.statSync(tp).size;
    const fd = fsLike.openSync(tp, "r");
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    try {
      fsLike.readSync(fd, buf, 0, len, size - len);
    } finally {
      fsLike.closeSync(fd);
    }
    const lines = buf.toString("utf8").split("\n").reverse();
    for (const l of lines) {
      let rec;
      try {
        rec = JSON.parse(l);
      } catch {
        continue;
      }
      const msg = rec?.message;
      if (rec?.type !== "assistant" || !msg) continue;
      const parts = Array.isArray(msg.content)
        ? msg.content
        : [{ type: "text", text: msg.content }];
      const text = parts
        .filter((p) => p?.type === "text" && typeof p.text === "string")
        .map((p) => p.text)
        .join("\n");
      if (text) return text;
    }
  } catch {
    /* unreadable transcript: nothing to file */
  }
  return "";
}

// SubagentStop core. Never throws to its caller's caller: the hook wraps it too.
export function fileSubagentInsights(payload, { root = insightRoot(payload) } = {}) {
  const recs = parseInsightLines(finalMessageOf(payload));
  return fileOnce(recs, { root, sessionId: payload?.session_id });
}
