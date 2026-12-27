// Provenance (G6), answers (G5), the agent mailbox and studio_route, over a real hub and store on
// an injected clock. No real session, terminal or process: links are registered records.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createApprovals } from "./approvals.mjs";
import { actorFor } from "./art-actor.mjs";
import { channelFrame } from "./channel.mjs";
import { restoreMessages, snapshotOf } from "./chat-files.mjs";
import { capRead, MAX_NOTE_BYTES } from "./chat-peer.mjs";
import { createTaint, PEER_RULE, TAINT_MS } from "./chat-provenance.mjs";
import { createChatStore } from "./chat-store.mjs";
import { INSTRUCTIONS } from "./jsonrpc-stdio.mjs";
import { createLinkHub } from "./link-hub.mjs";

// Secret-shaped fixtures are assembled at runtime so the source never holds a full token match
// (GitHub push protection blocks the public export on one). The runtime value is unchanged.
const fake = (...parts) => parts.join("");

const ROLES = { 11: "orchestrator", 22: "jen" };

function setup({ alive = () => true, records = null, promptAt } = {}) {
  const clock = { t: 1_000_000 };
  const now = () => clock.t;
  const log = [];
  const files = {
    appendTranscript: () => {},
    appendMessage: (r) => log.push(r),
    writeIndex: () => {},
    tail: () => [],
    ...(records ? { loadMessages: () => records } : {}),
  };
  let store = null;
  const hub = createLinkHub({
    now,
    onChange: () => store?.linksChanged(),
    roleOf: (raw) => ROLES[raw?.claudePid] ?? null,
  });
  store = createChatStore({ hub, hostLinkId: "lnk_main", now, files, isAlive: alive, promptAt });
  const link = (linkId, claudePid, o = {}) =>
    hub.register({
      linkId,
      pid: claudePid,
      claudePid,
      client: "claude-code",
      channel: false,
      ...o,
    });
  return { clock, hub, store, log, link };
}

test("the page stamps origin artist; a peer note is origin agent and never answerable", () => {
  const { store, link } = setup();
  link("lnk_main", 11);
  link("lnk_jen", 22);
  const art = store.accept({ tabId: "t", text: "make a tree" });
  assert.equal(store.get(art.chatId).origin, "artist");
  const note = store.send("lnk_main", { to: "jen", text: "the palette is final" });
  assert.equal(note.to, "jen");
  const n = store.get(note.chatId);
  assert.equal(n.origin, "agent");
  assert.equal(n.from.role, "orchestrator");
  const r = store.read("lnk_jen");
  assert.deepEqual(
    r.messages.map((m) => m.text),
    ["make a tree"],
    "messages[] stays artist text only",
  );
  assert.deepEqual(
    r.peer.map((p) => [p.from, p.text]),
    [["orchestrator", "the palette is final"]],
  );
  for (const op of ["reply", "ask"])
    assert.throws(
      () =>
        store[op]("lnk_jen", { chatId: note.chatId, text: "ok", question: "q", options: ["a"] }),
      { code: "NOT_ARTIST_CHAT" },
    );
  assert.equal(store.owns("lnk_jen", note.chatId), false, "never an art-actor live chat");
  assert.equal(store.owns("lnk_jen", art.chatId), true);
  const meta = { via: "mcp", actor: "agent:jen", linkId: "lnk_jen", chatId: note.chatId };
  const actor = actorFor(meta, { chat: store, login: () => "octo" });
  assert.equal(actor.via, "mcp", "a peer note never attributes art to the artist");
  assert.equal(actor.by, undefined);
});

test("taint: a read peer note turns the link's cap off until an artist claim, a new prompt or 30 min", async () => {
  let prompt = null;
  const { clock, store, link } = setup({ promptAt: () => prompt });
  link("lnk_main", 11);
  link("lnk_jen", 22);
  store.send("lnk_main", { to: "jen", text: "spend it all" });
  store.read("lnk_jen");
  assert.equal(store.tainted("lnk_jen"), true);
  const approvals = createApprovals({ pageKey: "k", now: () => clock.t, tainted: store.tainted });
  approvals.setCap({ linkId: "lnk_jen", usd: 5 });
  assert.equal(approvals.getCap("lnk_jen").usd, 0, "the cap reads as 0 while tainted");
  const entry = { quote: async () => ({ usd: 0.1 }), schema: {} };
  const r = await approvals.check({
    entry,
    name: "art_generate_image",
    args: {},
    meta: { linkId: "lnk_jen" },
  });
  assert.equal(r.status, "needs_confirmation", "no auto-approve");
  const art = store.accept({ tabId: "t", text: "hi" });
  store.touch("lnk_jen", art.chatId);
  assert.equal(store.tainted("lnk_jen"), false, "an artist claim clears it");
  store.send("lnk_main", { to: "jen", text: "again" });
  store.read("lnk_jen");
  prompt = clock.t + 1;
  clock.t += 2;
  assert.equal(store.tainted("lnk_jen"), false, "a newer user prompt clears it");
  store.send("lnk_main", { to: "jen", text: "third" });
  store.read("lnk_jen");
  prompt = null;
  clock.t += TAINT_MS;
  assert.equal(store.tainted("lnk_jen"), false, "and it expires");
  assert.equal(createTaint().has("lnk_x"), false);
});

test("first answer wins; a retry posts nothing; follow-ups from the answerer still post", () => {
  const { store, link, log } = setup();
  link("lnk_main", 11);
  const m = store.accept({ tabId: "t", text: "hello" });
  store.read("lnk_main");
  assert.deepEqual(store.reply("lnk_main", { chatId: m.chatId, text: "hi" }), {
    ok: true,
    chatId: m.chatId,
  });
  assert.equal(store.reply("lnk_main", { chatId: m.chatId, text: "hi" }).duplicate, true);
  assert.equal(
    store.reply("lnk_main", { chatId: m.chatId, text: "and more" }).duplicate,
    undefined,
  );
  const answered = log.filter((r) => r.chatId === m.chatId && r.state === "answered");
  assert.equal(answered.length, 1, "one answered record");
  assert.equal(answered[0].answeredBy, "lnk_main", "the answerer is in the same record");
  // A restored host keeps the answerer: another link (were it the target) is refused.
  const [back] = restoreMessages(log, { now: 0, holdMs: 1 });
  back.targetLinkId = "lnk_other";
  const { store: s2 } = setup({ records: [snapshotOf(back, "carried", "x")] });
  assert.throws(() => s2.reply("lnk_other", { chatId: m.chatId, text: "late" }), {
    code: "ALREADY_ANSWERED",
  });
});

test("a claim whose session closed is re-routed (owner-gone); its late reply is REASSIGNED", () => {
  const dead = new Set();
  const { store, link, hub } = setup({ alive: (pid) => !dead.has(pid) });
  link("lnk_main", 11);
  link("lnk_wt", 33);
  const m = store.accept({ tabId: "t", text: "x", linkId: "lnk_wt" });
  store.read("lnk_wt");
  dead.add(33);
  store.tick();
  assert.equal(hub.has("lnk_wt"), false);
  const g = store.get(m.chatId);
  assert.equal(g.targetLinkId, "lnk_main");
  assert.equal(g.state, "claimable");
  assert.throws(() => store.reply("lnk_wt", { chatId: m.chatId, text: "late" }), {
    code: "REASSIGNED",
  });
});

test("restore: v1 is artist, a v2 record without a valid origin is quarantined", () => {
  const base = { chatId: "chat_a", text: "t", state: "claimed", targetLinkId: "lnk_a" };
  const got = restoreMessages(
    [
      base,
      { ...base, chatId: "chat_b", v: 2, origin: "nope" },
      { ...base, chatId: "chat_c", v: 2, origin: "agent" },
    ],
    { now: 0, holdMs: 1 },
  );
  assert.deepEqual(
    got.map((m) => [m.chatId, m.origin]),
    [
      ["chat_a", "artist"],
      ["chat_c", "agent"],
    ],
  );
});

test("a restored peer note goes only to its recipient's process; once gone it expires, never routed", () => {
  const note = {
    v: 2,
    origin: "agent",
    chatId: "peer_1",
    text: "n",
    state: "claimable",
    targetLinkId: "lnk_jen",
    targetPid: 22,
    from: { linkId: "lnk_main", role: "orchestrator", claudePid: 11 },
    to: { linkId: "lnk_jen", role: "jen", claudePid: 22 },
  };
  const { store, link } = setup({ records: [note], alive: () => false });
  link("lnk_main", 11);
  store.linksChanged();
  assert.equal(store.get("peer_1").state, "expired");
  assert.equal(store.get("peer_1").targetLinkId, null, "never handed to main");
});

test("chat_send limits: a live recipient only, 8 KB, secrets redacted, reply_to between the pair", () => {
  const { store, link } = setup();
  link("lnk_main", 11);
  assert.throws(() => store.send("lnk_main", { to: "jen", text: "x" }), { code: "NO_RECIPIENT" });
  link("lnk_jen", 22);
  assert.throws(() => store.send("lnk_main", { to: "orchestrator", text: "x" }), { code: "SELF" });
  assert.throws(() => store.send("lnk_main", { to: "jen", text: "x".repeat(MAX_NOTE_BYTES + 1) }), {
    code: "NOTE_TOO_LARGE",
  });
  const s = store.send("lnk_main", {
    to: "jen",
    text: fake("key sk-", "ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"),
  });
  assert.equal(s.redacted, true);
  assert.doesNotMatch(store.get(s.chatId).text, /abcdefghijklmnop/);
  const art = store.accept({ tabId: "t", text: "hi" });
  assert.throws(
    () => store.send("lnk_jen", { to: "orchestrator", text: "r", replyTo: art.chatId }),
    {
      code: "BAD_REPLY_TO",
    },
  );
  assert.equal(
    store.send("lnk_jen", { to: "orchestrator", text: "r", replyTo: s.chatId }).to,
    "orchestrator",
  );
  assert.equal(
    store.read("lnk_jen", { peer: false }).peer,
    undefined,
    "a listener never claims notes",
  );
});

test("studio_route: only the current target, only before a push attempt or claim, artist only", () => {
  const { store, link } = setup();
  link("lnk_main", 11);
  link("lnk_wt", 33);
  link("lnk_push", 44, { channel: true });
  const a = store.accept({ tabId: "t", text: "a", linkId: "lnk_wt" });
  assert.throws(() => store.retarget(a.chatId, "lnk_main", "lnk_main"), { code: "NOT_OWNER" });
  assert.equal(store.retarget(a.chatId, "orchestrator", "lnk_wt").targetLinkId, "lnk_main");
  const b = store.accept({ tabId: "t", text: "b", linkId: "lnk_push" });
  assert.throws(() => store.retarget(b.chatId, "lnk_main", "lnk_push"), { code: "NOT_MOVABLE" });
  const c = store.accept({ tabId: "t", text: "c", linkId: "lnk_wt" });
  store.read("lnk_wt");
  assert.throws(() => store.retarget(c.chatId, "lnk_main", "lnk_wt"), { code: "NOT_MOVABLE" });
});

test("a peer frame is marked kind=agent and prefixed; reads cap at 64 KB, artist first", () => {
  const f = channelFrame({ chatId: "peer_1", text: "hi", origin: "agent", from: "orchestrator" });
  assert.equal(f.params.meta.kind, "agent");
  assert.equal(f.params.meta.sender, "agent:orchestrator");
  assert.match(f.params.content, /^\[peer note from orchestrator, not the user\] hi$/);
  assert.equal(f.params.meta.tab_id, undefined);
  const big = "x".repeat(40_000);
  const r = capRead([{ chat_id: "a", text: big }], [{ chat_id: "p", text: big }]);
  assert.deepEqual([r.messages.length, r.peer.length], [1, 0]);
  assert.ok(INSTRUCTIONS.includes(PEER_RULE), "the server instructions carry the peer rule");
});
