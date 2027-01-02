// studio-chat-target: the tab's opener pin survives a reload, rides on every chat POST, moves with
// "Send to another session", and names the target in the chat status line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openerOf, pinned, setOpener, targetLabel, targetLink } from "./studio-chat-target.js";

function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

test("the pin rides on main chat, ask answers and thread messages", () => {
  const s = fakeStorage();
  assert.deepEqual(pinned({ tabId: "t", text: "hi" }, s), { tabId: "t", text: "hi" }, "no opener");
  s.setItem("ssOpener", "lnk_b");
  assert.deepEqual(pinned({ tabId: "t", text: "hi" }, s), {
    tabId: "t",
    text: "hi",
    linkId: "lnk_b",
  });
  assert.equal(pinned({ tabId: "t", text: "Yes", askId: "ask_1" }, s).linkId, "lnk_b");
  assert.equal(pinned({ tabId: "t", text: "x", threadId: "th_1" }, s).linkId, "lnk_b");
  s.setItem("ssOpener", "<script>");
  assert.equal(openerOf(s), null, "a malformed value is ignored");
});

test("it survives a reload (a new module instance over the same storage) and a move updates it", async () => {
  const s = fakeStorage();
  setOpener("lnk_a", s);
  const again = await import(`./studio-chat-target.js?reload=${Date.now()}`);
  assert.equal(again.openerOf(s), "lnk_a");
  again.setOpener("lnk_c", s);
  assert.equal(openerOf(s), "lnk_c");
  setOpener(null, s);
  assert.equal(openerOf(s), null);
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(openerOf(broken), null);
});

test("the status line names the tab's own session", () => {
  const links = [
    {
      linkId: "lnk_a",
      client: "codex-mcp-client",
      branch: "main",
      startedAt: "2026-11-22T09:05:00",
    },
    {
      linkId: "lnk_b",
      client: "codex-mcp-client",
      branch: "feat",
      startedAt: "2026-11-22T10:30:00",
    },
  ];
  assert.equal(targetLink(links, "lnk_b"), links[1]);
  assert.equal(targetLink(links, "lnk_gone"), null, "two links, no pin: unknown");
  assert.equal(targetLink([links[0]], null), links[0], "the only link");
  assert.equal(targetLabel(links[1]), "Talking to Codex · feat · started 10:30");
  assert.equal(targetLabel({ client: "codex", branch: null }), "Talking to Codex");
  assert.equal(targetLabel(null), null);
});
