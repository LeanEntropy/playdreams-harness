// Phase 1 lifecycle declutter for the Companion index. PURE, render-time derivation
// — it writes NO state (archive.json is untouched; a "closed" verdict is reversible
// by simply replying). Given the assembled index entries + the RESOLVED reply set, it
// sorts each entry onto one of three shelves so renderIndex can lead with the open
// decisions and tuck reference/closed items aside:
//   feed       — a live/open decision, or an approved one (kept visible)
//   reference  — a plain reference/info document (never an inbox item)
//   closed     — superseded-by-approval, or resolved-but-never-approved past the window
//
// The rule is PROGRESS-based, not time-only:
//   1. Recency window (default 3 days, COMPANION_LIFECYCLE_DAYS): anything created OR
//      updated within the window stays in the feed, whatever its status.
//   2. Past the window, an APPROVED item stays in the feed; its older superseded
//      siblings on the same `group` (the "same screen/ref" key) move to `closed`.
//   3. Past the window, an OPEN/unresolved item stays in the feed (it still needs
//      attention); a RESOLVED-but-never-approved item moves to `closed` (the flagged
//      default for "acked but not blessed").
//
// Determinism (review finding D6): `now` + `windowDays` thread in as one params object;
// this module NEVER reads the wall clock itself, and every test freezes `now`.
// windowDays<=0 disables the time-based close (0 = off) — reference routing stays on,
// since it is a categorization, not a decluttering-by-time.

export const DEFAULT_LIFECYCLE_DAYS = 3;

// The human verdicts that mean "approved / accepted" (an approve-family outcome). A
// visual-choice "choose" counts — the human picked an option.
const APPROVE_VERDICTS = new Set([
  "approve",
  "approved",
  "accept",
  "accepted",
  "keep",
  "pick",
  "picked",
  "choose",
  "chosen",
  "yes",
  "ok",
  "ship",
]);

// Is THIS reply an approval? Exported because "the human approved it" is an event other
// loops need to key off (taste memory records the approved exemplar), and a second copy of
// the verdict vocabulary is how those loops silently drift apart. Case/space-insensitive.
export function isApproveVerdict(verdict) {
  return APPROVE_VERDICTS.has(
    String(verdict ?? "")
      .trim()
      .toLowerCase(),
  );
}

// Statuses that mean "still open / unresolved" — the human's or the agent's court, but
// not settled. These stay visible past the window (edge case #3a).
const OPEN_STATUSES = new Set(["awaiting-review", "review", "changes", "agent-working"]);

// Resolve the window (in days) from the environment. Default 3; 0 disables the
// time-based close; a non-numeric/negative value falls back to the default.
export function lifecycleDaysFromEnv(env = process.env) {
  const raw = env?.COMPANION_LIFECYCLE_DAYS;
  if (raw == null || raw === "") return DEFAULT_LIFECYCLE_DAYS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_LIFECYCLE_DAYS;
}

// Age in days between an ISO timestamp and `now`. Unparseable -> Infinity, so a
// missing/garbage stamp reads as "old", never "fresh" (fail toward decluttering).
function ageDays(tsIso, nowIso) {
  const t = Date.parse(tsIso);
  const n = Date.parse(nowIso);
  if (!Number.isFinite(t) || !Number.isFinite(n)) return Infinity;
  return (n - t) / 86400000;
}

// The newest activity ISO for an entry: its own updatedAt/date PLUS the newest resolved
// reply and agent event on its scope — a human reply or an agent ack RESETS the recency
// clock (so replying un-closes an item).
export function lastActivityOf(entry, { replies = [], agentEvents = [] } = {}) {
  const scope = entry.scope || "";
  let latest = entry.updatedAt || entry.date || "";
  if (scope) {
    for (const r of replies) if (r.scope === scope && r.ts && r.ts > latest) latest = r.ts;
    for (const e of agentEvents) if (e.scope === scope && e.ts && e.ts > latest) latest = e.ts;
  }
  return latest;
}

// A plain reference/info document — routed to the shelf, never the inbox.
export function isReference(entry) {
  if (entry.kind === "session" && entry.mode === "reference") return true;
  const s = String(entry.status || "").toLowerCase();
  return s === "info" || s === "reference";
}

// Approved iff the entry's own status already reads approved (rounds compute this from a
// keep/pick verdict) OR the latest resolved verdict on its scope is an approve-family
// verdict (sessions — e.g. a visual-choice "choose").
export function isApproved(entry, { replies = [] } = {}) {
  if (String(entry.status || "").toLowerCase() === "approved") return true;
  const scope = entry.scope || "";
  let latest = null;
  if (scope) for (const r of replies) if (r.scope === scope) latest = r; // append order: last wins
  return isApproveVerdict(latest?.verdict);
}

function isOpen(entry) {
  return OPEN_STATUSES.has(String(entry.status || "").toLowerCase());
}

// Annotate each entry with `shelf` ∈ feed|reference|closed (+ `closedReason` when
// closed). Pure; NEVER reads the wall clock. Entries are returned as shallow copies
// (the originals are untouched).
export function deriveLifecycle(
  entries = [],
  { now, windowDays = DEFAULT_LIFECYCLE_DAYS, replies = [], agentEvents = [] } = {},
) {
  const nowIso = typeof now === "function" ? now() : now || new Date().toISOString();
  const ctx = { replies, agentEvents };

  // Approval winner per group: the newest-activity approved entry. Its OLDER siblings on
  // the same group are the "previous/superseded" ones that archive (rule 2).
  const winners = new Map(); // group -> { entry, ts }
  for (const e of entries) {
    if (!e.group || !isApproved(e, ctx)) continue;
    const ts = String(lastActivityOf(e, ctx));
    const cur = winners.get(e.group);
    if (!cur || ts > cur.ts) winners.set(e.group, { entry: e, ts });
  }

  return entries.map((e) => {
    if (isReference(e)) return { ...e, shelf: "reference" };
    if (windowDays <= 0) return { ...e, shelf: "feed" }; // time-based close disabled

    const activity = String(lastActivityOf(e, ctx));
    if (ageDays(activity, nowIso) <= windowDays) return { ...e, shelf: "feed" }; // rule 1

    // Past the window:
    const win = e.group ? winners.get(e.group) : null;
    if (win && win.entry !== e && activity < win.ts) {
      return { ...e, shelf: "closed", closedReason: "superseded" }; // rule 2
    }
    if (isApproved(e, ctx)) return { ...e, shelf: "feed" }; // rule 2: approved stays visible
    if (isOpen(e)) return { ...e, shelf: "feed" }; // rule 3a: open/unresolved stays visible
    return { ...e, shelf: "closed", closedReason: "resolved" }; // rule 3b (flagged default)
  });
}
