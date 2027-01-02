// chat-route: the tab's pin (its opener session) beats the last active link and the host link; a
// pin whose link is gone falls back to that order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatRouter } from "./chat-route.mjs";

function router(ids, active = null) {
  const links = ids.map((linkId) => ({ linkId, pid: 1 }));
  const hub = { has: (id) => ids.includes(id), list: () => links };
  const states = [];
  const r = createChatRouter({
    hub,
    hostLinkId: "lnk_host",
    linkInfo: (id) => links.find((l) => l.linkId === id) ?? null,
    setState: (m, s) => states.push([m.chatId, s]),
    isAlive: () => true,
    now: () => 0,
    lastActive: () => active,
  });
  return { r, states };
}

test("with three links, the pinned second one wins over the host and the last active link", () => {
  const { r, states } = router(["lnk_host", "lnk_two", "lnk_three"], "lnk_three");
  assert.equal(r.pickTarget("lnk_two"), "lnk_two");
  const m = { chatId: "c1" };
  r.dispatch(m, r.pickTarget("lnk_two"), "accepted");
  assert.equal(m.targetLinkId, "lnk_two");
  assert.deepEqual(states, [["c1", "claimable"]]);
});

test("a gone pin falls back: last active, then the host, then the newest link", () => {
  assert.equal(
    router(["lnk_host", "lnk_three"], "lnk_three").r.pickTarget("lnk_gone"),
    "lnk_three",
  );
  assert.equal(router(["lnk_host", "lnk_three"]).r.pickTarget("lnk_gone"), "lnk_host");
  assert.equal(router(["lnk_a", "lnk_b"]).r.pickTarget("lnk_gone"), "lnk_b");
  assert.equal(router([]).r.pickTarget("lnk_gone"), null);
});
