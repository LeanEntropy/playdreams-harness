// The studio chat's delivery status, the whole way: sending → delivered → (slow hint) → reading →
// working → answered, plus queued, failed, the optimistic-row adoption and "movable".
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptLocal,
  addLocal,
  applyEvent,
  CLAIM_HINT_MS,
  chatOffReason,
  createChatModel,
  failLocal,
  indicator,
  movable,
  needsTick,
  READING_MS,
  statusOf,
} from "./studio-chat-model.js";

const T0 = 1_700_000_000_000;
const TAB = "tab_1";
const ctx = (now) => ({ tabId: TAB, now });
const state = (chatId, s, extra = {}) => ({
  kind: "state",
  chatId,
  targetLinkId: "lnk_a",
  state: s,
  delivery: "pull",
  ...extra,
});

test("a sent message walks sending → delivered → reading → working → answered", () => {
  const m = createChatModel();
  const row = addLocal(m, { text: "make it bluer", tabId: TAB, now: T0 });
  assert.equal(statusOf(m, row, T0).key, "sending");
  assert.equal(indicator(m, T0), null);

  acceptLocal(
    m,
    row.localId,
    { chatId: "c1", targetLinkId: "lnk_a", state: "claimable", delivery: "pull" },
    T0 + 100,
  );
  assert.deepEqual(statusOf(m, row, T0 + 200), {
    key: "delivered",
    slow: false,
    delivery: "pull",
    targetLinkId: "lnk_a",
  });
  assert.equal(needsTick(m, T0 + 200), true, "the slow hint is time-driven");

  applyEvent(m, state("c1", "claimed"), ctx(T0 + 1000));
  assert.equal(statusOf(m, row, T0 + 1000).key, "reading");
  assert.deepEqual(indicator(m, T0 + 1000), { phase: "reading", chatId: "c1" });
  assert.deepEqual(indicator(m, T0 + 1000 + READING_MS), { phase: "working", chatId: "c1" });

  applyEvent(
    m,
    { kind: "reply", chatId: "c1", linkId: "lnk_a", text: "done", at: "x" },
    ctx(T0 + 9000),
  );
  assert.equal(statusOf(m, row, T0 + 9000).key, "answered");
  assert.equal(indicator(m, T0 + 9000), null, "the reply ends the working indicator");
  assert.equal(needsTick(m, T0 + 9000), false);
  assert.deepEqual(
    m.rows.map((r) => r.type),
    ["message", "reply"],
  );
});

test("no claim within CLAIM_HINT_MS turns on the gentle 'may be busy' hint", () => {
  const m = createChatModel();
  const row = addLocal(m, { text: "hi", tabId: TAB, now: T0 });
  acceptLocal(m, row.localId, { chatId: "c1", state: "claimable", delivery: "pull" }, T0);
  assert.equal(statusOf(m, row, T0 + CLAIM_HINT_MS - 1).slow, false);
  assert.equal(statusOf(m, row, T0 + CLAIM_HINT_MS).slow, true);
  assert.equal(needsTick(m, T0 + CLAIM_HINT_MS), false, "nothing more changes on its own");
  applyEvent(m, state("c1", "claimed"), ctx(T0 + CLAIM_HINT_MS + 1));
  assert.equal(
    statusOf(m, row, T0 + CLAIM_HINT_MS + 1).key,
    "reading",
    "a push confirm counts as read",
  );
});

test("the server's copy of this tab's message adopts the optimistic row, in either order", () => {
  const m = createChatModel();
  const row = addLocal(m, { text: "hello", tabId: TAB, now: T0 });
  // The SSE `message` (and a state) can land before the POST answers.
  applyEvent(
    m,
    { kind: "message", chatId: "c1", tabId: TAB, sender: "artist", text: "hello", at: "x" },
    ctx(T0 + 5),
  );
  applyEvent(m, state("c1", "claimed"), ctx(T0 + 6));
  acceptLocal(m, row.localId, { chatId: "c1", state: "claimable" }, T0 + 7);
  assert.equal(m.rows.length, 1, "one row, not two");
  assert.equal(
    statusOf(m, row, T0 + 8).key,
    "reading",
    "the later state is not overwritten by the POST's",
  );
});

test("another tab's message is its own row; a failed POST reads 'failed'; no session reads 'queued'", () => {
  const m = createChatModel();
  const other = applyEvent(
    m,
    { kind: "message", chatId: "c9", tabId: "tab_2", text: "hey", at: new Date(T0).toISOString() },
    ctx(T0),
  );
  assert.equal(other.sender, "artist");
  assert.equal(statusOf(m, other, T0).key, "delivered");

  const bad = addLocal(m, { text: "x", tabId: TAB, now: T0 });
  failLocal(m, bad.localId);
  assert.equal(statusOf(m, bad, T0).key, "failed");

  applyEvent(m, state("c9", "queued", { targetLinkId: null, delivery: "queued" }), ctx(T0));
  assert.equal(statusOf(m, other, T0).key, "queued");
});

test("only unclaimed, unanswered messages can move to another session", () => {
  const m = createChatModel();
  for (const id of ["c1", "c2", "c3"])
    applyEvent(m, { kind: "message", chatId: id, tabId: TAB, text: id, at: "x" }, ctx(T0));
  applyEvent(m, state("c2", "claimed"), ctx(T0));
  applyEvent(m, state("c3", "answered"), ctx(T0));
  assert.deepEqual(
    movable(m, T0).map((r) => r.chatId),
    ["c1"],
  );
});

test("an ask is a row with its options, and it answers its chat", () => {
  const m = createChatModel();
  applyEvent(m, { kind: "message", chatId: "c1", tabId: TAB, text: "which?", at: "x" }, ctx(T0));
  const ask = applyEvent(
    m,
    {
      kind: "ask",
      askId: "ask_1",
      chatId: "c1",
      linkId: "lnk_a",
      question: "Pick",
      options: ["a", 2],
      at: "x",
    },
    ctx(T0),
  );
  assert.deepEqual(ask.options, ["a", "2"]);
  assert.equal(statusOf(m, m.rows[0], T0).key, "answered");
  assert.equal(applyEvent(m, null, ctx(T0)), null);
  assert.equal(applyEvent(m, { kind: "bogus" }, ctx(T0)), null);
});

test("the assistant turn: reading, then step lines while working, collapsed once answered", async () => {
  const { turnOf, removeRow } = await import("./studio-chat-model.js");
  const m = createChatModel();
  applyEvent(m, { kind: "message", chatId: "c1", tabId: TAB, text: "go", at: "x" }, ctx(T0));
  assert.deepEqual(turnOf(m, "c1", T0), { steps: [], thinking: null }, "nothing until claimed");
  applyEvent(m, state("c1", "claimed"), ctx(T0));
  assert.equal(turnOf(m, "c1", T0 + 1).thinking, "reading");
  applyEvent(
    m,
    { kind: "activity", chatId: "c1", linkId: "lnk_a", label: "Reading the gallery", at: "y" },
    ctx(T0 + 2),
  );
  assert.deepEqual(turnOf(m, "c1", T0 + 2), {
    steps: [{ label: "Reading the gallery", at: "y" }],
    thinking: "working",
  });
  applyEvent(m, { kind: "reply", chatId: "c1", linkId: "lnk_a", text: "ok", at: "z" }, ctx(T0 + 3));
  assert.equal(turnOf(m, "c1", T0 + 3).thinking, null);
  applyEvent(
    m,
    { kind: "activity", chatId: "c1", linkId: "lnk_a", label: "late", at: "w" },
    ctx(T0 + 4),
  );
  assert.equal(turnOf(m, "c1", T0 + 4).steps.length, 1, "a step after the reply is dropped");

  // A step whose claim event was missed still proves the session holds the message.
  applyEvent(m, { kind: "message", chatId: "c2", tabId: TAB, text: "more", at: "x" }, ctx(T0));
  applyEvent(
    m,
    { kind: "activity", chatId: "c2", linkId: "lnk_a", label: "x".repeat(300), at: "y" },
    ctx(T0 + 5),
  );
  assert.equal(turnOf(m, "c2", T0 + 5).thinking, "working");
  assert.equal(turnOf(m, "c2", T0 + 5).steps[0].label.length, 120, "labels are capped");

  // Retry: the failed row leaves; its text goes out again as a new row.
  const bad = addLocal(m, { text: "again", tabId: TAB, now: T0 });
  failLocal(m, bad.localId);
  removeRow(m, bad);
  assert.equal(m.rows.includes(bad), false);
});

test("history rows keep the host-stamped thread, image and result ids (cards survive a reload)", () => {
  const m = createChatModel();
  const ctx = { tabId: TAB, now: T0 };
  const t = { threadId: "th_aaaaaaaaaaaa", imageId: "i-004" };
  applyEvent(
    m,
    { kind: "message", chatId: "c1", tabId: "tab_x", text: "bluer", at: "x", ...t },
    ctx,
  );
  applyEvent(
    m,
    {
      kind: "reply",
      chatId: "c1",
      text: "3 takes",
      images: ["i-005", "i-006", "i-007", "x-1"],
      artIds: ["a1"],
      ...t,
    },
    ctx,
  );
  applyEvent(
    m,
    { kind: "ask", askId: "ask_1", chatId: "c1", question: "?", options: ["a"], ...t },
    ctx,
  );
  const [msg, reply, ask] = m.rows;
  assert.deepEqual([msg.threadId, msg.imageId], [t.threadId, t.imageId]);
  assert.deepEqual(reply.images, ["i-005", "i-006", "i-007"], "only i-NNN ids become cards");
  assert.deepEqual(reply.artIds, ["a1"]);
  assert.equal(reply.threadId, t.threadId);
  assert.equal(ask.imageId, t.imageId);
  applyEvent(m, { kind: "reply", chatId: "c2", text: "plain" }, ctx);
  assert.deepEqual(m.rows.at(-1).images, []);
  assert.equal(m.rows.at(-1).threadId, undefined);
});

test("a studio_open tab with no usable generation says why it has no chat, never nothing", () => {
  const tab = { token: "t", pageKey: "k" };
  assert.equal(chatOffReason({ ...tab, generation: "a3f09c1e" }), null);
  assert.equal(chatOffReason({ ...tab, generation: 1 }), null);
  assert.equal(
    chatOffReason({ generation: null }),
    null,
    "tokenless: the shell banners NO_SESSION",
  );
  assert.equal(chatOffReason({ token: "t", generation: null }), null, "Companion/capture tab");
  for (const generation of [null, undefined, "", Number.NaN])
    assert.match(chatOffReason({ ...tab, generation }), /not connected to the studio chat.*Reload/);
});
