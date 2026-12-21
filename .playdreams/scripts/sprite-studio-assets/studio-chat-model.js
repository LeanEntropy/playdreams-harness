// The studio chat's pure state (no DOM): the rows of the conversation, the delivery state of each
// artist message, and what the panel should say about it. The host emits `chat` events — `message`
// (the artist's text, accepted), `state` (queued / pushed / claimable / claimed / confirmed /
// answered), `reply`, `ask` and `activity` (a step line: the session called a studio/art action
// while working on that message) — and the page adds its own optimistic "sending" row before the
// POST returns. Replies arrive whole (the session answers with one chat_reply call), so there is no
// token stream to show; the thinking indicator and the step lines cover the wait. Loaded by the
// browser and by node:test alike.

/** No claim this long after delivery: tell the artist the session may be busy. */
export const CLAIM_HINT_MS = 15_000;
/** After a claim the indicator reads "reading…" this long, then "working on it…". */
export const READING_MS = 5_000;

const READ_STATES = new Set(["claimed", "confirmed"]);

export function createChatModel() {
  return {
    rows: [],
    states: new Map(),
    answered: new Set(),
    claimedAt: new Map(),
    steps: new Map(), // chatId → [{ label, at }]
    nextLocal: 1,
  };
}

const STEP_LIMIT = 50;

/** Drop a row (the artist pressed Retry on a failed send; the text is sent again as a new row). */
export function removeRow(model, row) {
  const i = model.rows.indexOf(row);
  if (i >= 0) model.rows.splice(i, 1);
}

/**
 * The assistant slot under an artist message: its step lines and whether to show the thinking
 * indicator — { steps, thinking: null | "reading" | "working" }.
 */
export function turnOf(model, chatId, now) {
  const steps = model.steps.get(chatId) ?? [];
  if (model.answered.has(chatId) || !READ_STATES.has(model.states.get(chatId)?.state))
    return { steps, thinking: null };
  const since = model.claimedAt.get(chatId) ?? now;
  return { steps, thinking: steps.length || now - since >= READING_MS ? "working" : "reading" };
}

const IMAGE_RE = /^i-\d{3,6}$/;
/** A row's image-thread identity and collection result ids, as the host stamped them. */
const threadOf = (e) => (typeof e.threadId === "string" ? { threadId: e.threadId, imageId: String(e.imageId ?? "") } : {});
const idList = (v, ok) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && ok(x)) : []);

const ms = (iso, fallback) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : fallback;
};
const findMessage = (model, chatId) =>
  model.rows.find((r) => r.type === "message" && r.chatId === chatId);

/** The artist pressed Send: an optimistic row, matched to the server's copy once it answers. */
export function addLocal(model, { text, tabId, now }) {
  const row = {
    type: "message",
    localId: model.nextLocal++,
    chatId: null,
    tabId,
    sender: "artist",
    text,
    at: new Date(now).toISOString(),
    deliveredAt: null,
    failed: false,
  };
  model.rows.push(row);
  return row;
}

/** The POST was accepted: the row now has its chatId (and maybe already a later state). */
export function acceptLocal(model, localId, result, now) {
  const row = model.rows.find((r) => r.localId === localId);
  if (!row || !result?.chatId) return;
  const dup = findMessage(model, result.chatId);
  if (dup && dup !== row) model.rows.splice(model.rows.indexOf(dup), 1);
  row.chatId = result.chatId;
  row.deliveredAt ??= now;
  if (result.state && !model.states.has(row.chatId)) model.states.set(row.chatId, result);
}

export function failLocal(model, localId) {
  const row = model.rows.find((r) => r.localId === localId);
  if (row) row.failed = true;
}

function setState(model, e, now) {
  if (typeof e.chatId !== "string") return;
  model.states.set(e.chatId, e);
  if (e.state === "answered") model.answered.add(e.chatId);
  if (READ_STATES.has(e.state) && !model.claimedAt.has(e.chatId)) model.claimedAt.set(e.chatId, now);
}

/**
 * Apply one `chat` event from the host (or one history entry). Returns the row it added, if any.
 * A `message` from this tab adopts the matching optimistic row instead of adding a second one.
 */
export function applyEvent(model, e, { tabId, now }) {
  if (!e || typeof e !== "object") return null;
  if (e.kind === "state") {
    setState(model, e, now);
    return null;
  }
  if (e.kind === "activity") {
    if (typeof e.chatId !== "string" || typeof e.label !== "string" || model.answered.has(e.chatId)) return null;
    const list = model.steps.get(e.chatId) ?? [];
    if (list.length < STEP_LIMIT) list.push({ label: e.label.slice(0, 120), at: e.at });
    model.steps.set(e.chatId, list);
    // A step proves the session holds the message, even if its claim event was missed.
    if (!READ_STATES.has(model.states.get(e.chatId)?.state))
      setState(model, { chatId: e.chatId, state: "claimed", targetLinkId: e.linkId }, now);
    return null;
  }
  if (e.kind === "message") {
    if (typeof e.chatId !== "string" || findMessage(model, e.chatId)) return null;
    const mine = model.rows.find(
      (r) => r.type === "message" && !r.chatId && !r.failed && r.tabId === e.tabId && r.text === e.text,
    );
    if (mine && e.tabId === tabId) {
      mine.chatId = e.chatId;
      mine.deliveredAt ??= now;
      return null;
    }
    const row = {
      type: "message",
      chatId: e.chatId,
      tabId: e.tabId,
      sender: typeof e.sender === "string" ? e.sender : "artist",
      text: String(e.text ?? ""),
      at: e.at,
      deliveredAt: ms(e.at, now),
      failed: false,
      ...threadOf(e),
    };
    model.rows.push(row);
    return row;
  }
  if (e.kind === "reply" || e.kind === "ask") {
    if (typeof e.chatId === "string") model.answered.add(e.chatId);
    const row =
      e.kind === "reply"
        ? {
            type: "reply",
            chatId: e.chatId,
            linkId: e.linkId,
            text: String(e.text ?? ""),
            at: e.at,
            artIds: idList(e.artIds, () => true),
            images: idList(e.images, (x) => IMAGE_RE.test(x)),
            ...threadOf(e),
          }
        : {
            type: "ask",
            askId: e.askId,
            chatId: e.chatId,
            linkId: e.linkId,
            question: String(e.question ?? ""),
            options: Array.isArray(e.options) ? e.options.map(String) : [],
            at: e.at,
            ...threadOf(e),
          };
    model.rows.push(row);
    return row;
  }
  return null;
}

/**
 * The delivery status of an artist message row:
 *   sending → delivered (→ slow after CLAIM_HINT_MS) → reading → answered; queued; failed.
 */
export function statusOf(model, row, now) {
  if (row.failed) return { key: "failed" };
  if (!row.chatId) return { key: "sending" };
  if (model.answered.has(row.chatId)) return { key: "answered" };
  const s = model.states.get(row.chatId);
  if (READ_STATES.has(s?.state)) return { key: "reading", targetLinkId: s.targetLinkId };
  if (s?.state === "queued") return { key: "queued" };
  const since = row.deliveredAt ?? now;
  return {
    key: "delivered",
    slow: now - since >= CLAIM_HINT_MS,
    delivery: s?.delivery ?? null,
    targetLinkId: s?.targetLinkId ?? null,
  };
}

/** Unanswered messages the artist may still move to another session (not yet claimed). */
export function movable(model, now) {
  return model.rows.filter((r) => {
    if (r.type !== "message" || !r.chatId) return false;
    const k = statusOf(model, r, now).key;
    return k === "delivered" || k === "queued";
  });
}

/** The working indicator: null, or { phase: "reading" | "working", chatId } for the newest claim. */
export function indicator(model, now) {
  let latest = null;
  let chatId = null;
  for (const r of model.rows) {
    if (r.type !== "message" || statusOf(model, r, now).key !== "reading") continue;
    const t = model.claimedAt.get(r.chatId) ?? now;
    if (latest === null || t >= latest) [latest, chatId] = [t, r.chatId];
  }
  if (latest === null) return null;
  return { phase: now - latest < READING_MS ? "reading" : "working", chatId };
}

/** Is the next status change time-driven (so the view should re-render on a timer)? */
export function needsTick(model, now) {
  return model.rows.some((r) => {
    if (r.type !== "message") return false;
    const s = statusOf(model, r, now);
    return (s.key === "delivered" && !s.slow) || s.key === "reading";
  });
}

/**
 * Why this tab cannot run the chat, or null when it can (or never had one). Only a tab that
 * studio_open bootstrapped (it holds a page key) has a chat; one whose generation is unusable used
 * to show no chat panel and say nothing, so it gets a visible reason with the way back. A tokenless
 * tab is bannered by the shell (NO_SESSION); a Companion or capture tab (token only) has no chat.
 */
export function chatOffReason({ token, generation, pageKey }) {
  if (!token || !pageKey) return null;
  const g = generation == null ? "" : String(generation);
  if (g && g !== "NaN") return null;
  return "This tab is not connected to the studio chat. Reload it, or reopen the studio from your terminal (studio_open).";
}

// The same event seen twice (once in the history, once on the stream that opened before it was read).
const eventKey = (e) => [e.kind, e.chatId, e.askId, e.at, e.text ?? e.question ?? e.label].join("|");

/**
 * Apply the history `h` ({ entries, states } or null when it failed), then the live events `held`
 * while it was in flight, skipping any the history already holds. The stream opens before the history
 * is read, so the two can overlap; history first keeps the log in order. → the held events applied.
 */
export function mergeHistory(model, h, held = [], ctx) {
  const seen = new Set();
  for (const e of h?.entries ?? []) {
    applyEvent(model, e, ctx);
    if (e && typeof e === "object") seen.add(eventKey(e));
  }
  // Open messages' current delivery state, so a reload still shows a claim.
  for (const s of h?.states ?? []) applyEvent(model, { kind: "state", ...s }, ctx);
  // A past message with no open state was answered (or its log rotated away): nothing pending.
  if (h) for (const r of model.rows) if (r.type === "message" && !model.states.has(r.chatId)) model.answered.add(r.chatId);
  const late = (held ?? []).filter((e) => e && typeof e === "object" && (e.kind === "state" || !seen.has(eventKey(e))));
  for (const e of late) applyEvent(model, e, ctx);
  return late;
}
