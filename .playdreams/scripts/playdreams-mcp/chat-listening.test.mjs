// The listening notice (D3): which links have a live rewake waiter, read on the host tick, carried
// by the link rows (/api/chat/history, the `links` broadcast on change, and a `links` frame on every
// live-stream connect). Runs with the default wake cap.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { REWAKE_REL } from "../lib/studio-host-live.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { listeningOf } from "./chat-listening.mjs";
import { createChatStore } from "./chat-store.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { httpRequest, openLive, pageHeaders, serveRoutes, waitFor } from "./studio-testkit.mjs";

const LIVE = 101;
const DEAD = 202;
const isAlive = (pid) => pid === LIVE;
function waiters(files) {
  const root = makeTempDir("chat-listening-");
  const dir = join(root, REWAKE_REL);
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files))
    writeFileSync(join(dir, name), typeof body === "string" ? body : JSON.stringify(body));
  return root;
}
const link = (linkId, o = {}) => ({ linkId, session: null, claudePid: null, ...o });

test("live and dead JSON pidfiles, a legacy pidfile, a stale session sharing claudePid", () => {
  const root = waiters({
    "claude-7.pid": { pid: LIVE, claudePid: 7, session: "S2" },
    "claude-8.pid": { pid: DEAD, claudePid: 8, session: "S3" },
    "S9.pid": String(LIVE),
    "S10.pid": String(DEAD),
    "claude-7.woke.json": "[]",
  });
  const links = [
    link("lnk_a", { claudePid: 7, session: "S1" }), // stored S1, waiter on S2: same process
    link("lnk_b", { claudePid: 8, session: "S3" }), // its waiter is dead
    link("lnk_c", { session: "S9" }), // an earlier version's waiter
    link("lnk_d", { session: "S10" }),
    link("lnk_e", { claudePid: 99, session: "S2" }), // another process's waiter does not count
  ];
  assert.deepEqual([...listeningOf(root, links, { isAlive })].sort(), ["lnk_a", "lnk_c"]);
  const bound = listeningOf(root, [link("lnk_f")], { isAlive, sessionOf: () => "S9" });
  assert.deepEqual([...bound], ["lnk_f"], "a chat_read binding counts");
  assert.deepEqual([...listeningOf(makeTempDir("none-"), links, { isAlive })], [], "no dir");
});

test("a push-proven channel link and the background listener's process count as listening", () => {
  const root = waiters({});
  const links = [
    link("lnk_p", { channel: true }),
    link("lnk_u", { channel: true }), // push not proven yet
    link("lnk_l", { claudePid: 7 }),
    link("lnk_x", { claudePid: 8 }),
  ];
  const listenerOf = () => ({ claudePid: 7 });
  const heard = listeningOf(root, links, { isAlive, proven: new Set(["lnk_p"]), listenerOf });
  assert.deepEqual([...heard].sort(), ["lnk_l", "lnk_p"]);
  assert.deepEqual([...listeningOf(root, links, { isAlive, listenerOf: () => null })], []);
});

test("the store broadcasts links only when the listening set changes", () => {
  let heard = new Set();
  const hub = createLinkHub({});
  const sent = [];
  const realBroadcast = hub.broadcast;
  hub.broadcast = (event, data) => {
    if (event === "links") sent.push(data.links.map((l) => [l.linkId, l.listening]));
    return realBroadcast(event, data);
  };
  const store = createChatStore({
    hub,
    hostLinkId: "lnk_a",
    listening: () => heard,
    isAlive: () => true,
  });
  hub.register({ linkId: "lnk_a", pid: 1, client: "claude-code" });
  store.linksChanged();
  const before = sent.length;
  store.tick();
  store.tick();
  assert.equal(sent.length, before, "unchanged: no broadcast");
  heard = new Set(["lnk_a"]);
  store.tick();
  assert.deepEqual(sent.at(-1), [["lnk_a", true]]);
  store.tick();
  assert.equal(sent.length, before + 1, "once per change");
  assert.equal(store.history().links[0].listening, true, "history rows carry it");
});

test("every live-stream connect gets a links frame with the current listening values", async () => {
  let heard = new Set();
  const s = await serveRoutes({ listening: () => heard });
  try {
    s.hub.register({ linkId: "lnk_a", pid: process.pid, client: "claude-code" });
    heard = new Set(["lnk_a"]);
    s.store.tick();
    for (let round = 0; round < 2; round++) {
      const live = await openLive(s);
      await waitFor(() => live.events.some((e) => e.event === "links"), 3000, "links frame");
      assert.equal(live.events[0].event, "host");
      const frame = live.events.find((e) => e.event === "links");
      assert.deepEqual(
        frame.data.links.map((l) => [l.linkId, l.listening]),
        [["lnk_a", true]],
        `connect ${round + 1}`,
      );
      live.close();
    }
    const h = await httpRequest(s.port, { path: "/api/chat/history", headers: pageHeaders(s) });
    assert.equal(h.json.links[0].listening, true);
  } finally {
    await s.close();
  }
});
