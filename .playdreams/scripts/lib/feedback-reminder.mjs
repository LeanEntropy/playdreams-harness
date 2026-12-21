// feedback-reminder — the Stop core of feature feedback capture. ADVISORY ONLY: it never blocks and
// never throws; its whole output is at most one line folded into the Stop hook's systemMessage.
//
// It first sweeps the turn's transcript into the archive (lib/feedback-archive.mjs), then looks at
// this session's `feedback` rows from a page registered to a feature (`feature-events.mjs
// register-page`). A row is handled when, after it, the store holds a `rule-added` for that feature
// or a `feedback-dismissed` naming it, or the feature's contract was written after it (a clause,
// paths or check write). Unhandled rows produce ONE reminder; the session's high-water seq then
// advances, so the same rows never remind twice.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { eventsRoot, readEvents } from "./feature-events-store.mjs";
import { hookRoot, sweepTranscript } from "./feedback-archive.mjs";

export const REMINDER_STATE_REL = `${STATE_DIR}/feedback-reminder.json`;
const MAX_SESSIONS = 50;

function readState(root) {
  try {
    const j = JSON.parse(readFileSync(join(root, REMINDER_STATE_REL), "utf8"));
    return j && typeof j.sessions === "object" && j.sessions ? j : { sessions: {} };
  } catch {
    return { sessions: {} };
  }
}

function saveState(root, state) {
  const keys = Object.keys(state.sessions);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SESSIONS))) delete state.sessions[k];
  const p = join(root, REMINDER_STATE_REL);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`);
  renameSync(tmp, p);
}

/** Pure: the unhandled registered-page feedback rows of `session` after `since`. */
export function unhandledFeedback(events, { session, since = 0, contractUpdatedAt = () => null }) {
  const fresh = events.filter(
    (e) =>
      e.kind === "feedback" && !e.elided && e.feature && e.session === session && e.seq > since,
  );
  const unhandled = fresh.filter((f) => {
    if (
      events.some(
        (e) =>
          e.seq > f.seq &&
          ((e.kind === "rule-added" && e.feature === f.feature) ||
            (e.kind === "feedback-dismissed" && e.target === f.seq)),
      )
    )
      return false;
    const upd = contractUpdatedAt(f.feature);
    return !(typeof upd === "string" && Date.parse(upd) > Date.parse(f.at));
  });
  return { fresh, unhandled };
}

export function reminderText(rows) {
  const byFeature = new Map();
  for (const r of rows) byFeature.set(r.feature, [...(byFeature.get(r.feature) ?? []), r.seq]);
  const parts = [...byFeature].map(([f, seqs]) => `${f} (feedback seq ${seqs.join(", ")})`);
  return (
    `[feature-feedback] Owner feedback archived this turn from a page registered to ${parts.join("; ")} ` +
    "has no rule, clause or dismissal after it. Record the owner's words: " +
    "node .playdreams/scripts/feature-contract.mjs add --feature <ID> --quote @- --source <seq> …, " +
    'or dismiss: feature-contract.mjs dismiss --feature <ID> --feedback <seq> --reason "…". Advisory.'
  );
}

/**
 * Stop core. Sweeps the transcript, then returns the reminder line ("" when none). When `canShow`
 * is false (a gate blocked or stood down) nothing advances, so the reminder waits for a later Stop.
 */
export async function onStopFeedback(
  payload,
  { cwd, root = cwd ? eventsRoot(cwd) : hookRoot(payload), canShow = true, now } = {},
) {
  try {
    const session = typeof payload?.session_id === "string" ? payload.session_id : null;
    sweepTranscript(root, payload?.transcript_path, { session, now });
    if (!canShow || !session) return "";
    const events = readEvents(root);
    const state = readState(root);
    const since = state.sessions[session] ?? 0;
    if (
      !events.some(
        (e) => e.kind === "feedback" && e.feature && e.session === session && e.seq > since,
      )
    )
      return "";
    const { readContract } = await import("./feature-contract-store.mjs");
    const contractUpdatedAt = (f) => {
      try {
        return readContract(root, f)?.updatedAt ?? null;
      } catch {
        return null;
      }
    };
    const { fresh, unhandled } = unhandledFeedback(events, { session, since, contractUpdatedAt });
    state.sessions[session] = Math.max(since, ...fresh.map((e) => e.seq));
    saveState(root, state);
    return unhandled.length ? reminderText(unhandled) : "";
  } catch {
    return "";
  }
}
