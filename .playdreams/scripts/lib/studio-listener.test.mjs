import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "../../hooks/studio-listener-gate.mjs";
import { createListen, withListenerStatus } from "../playdreams-mcp/chat-listen.mjs";
import { run } from "../studio-listener.mjs";
import {
  HANDLING_TTL_MS,
  IDLE_CAP_MS,
  LISTENER_SLACK_MS,
  listenerStatus,
  readListener,
  WAIT_MAX_MS,
  writeBeat,
} from "./studio-listener.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const DIR = ".playdreams/var/state/studio";
const alive = (pid) => pid === 111 || pid === 222 || pid === process.pid;
function project({ host = true, channelLinks, hostPid = 111 } = {}) {
  const root = makeTempDir("pd-listener-");
  mkdirSync(join(root, DIR, "chat"), { recursive: true });
  if (host)
    writeFileSync(
      join(root, DIR, "host.json"),
      JSON.stringify({ protocol: 2, nonce: "n", pid: hostPid }),
    );
  if (channelLinks)
    writeFileSync(
      join(root, DIR, "chat", "inbox-index.json"),
      JSON.stringify({ claimable: [], boundSessions: [], pushProven: [], channelLinks }),
    );
  return root;
}
const clock = (t0 = 1_000_000) => {
  const c = { t: t0 };
  c.now = () => c.t;
  return c;
};
const beat = (root, c, over = {}) =>
  writeBeat(
    root,
    { id: "jen-aaaaaaaa", pid: 222, state: "waiting", ttlMs: 360_000, ...over },
    c.now,
  );

test("status: none, alive within the TTL, stale after it or with a dead pid", () => {
  const root = project();
  const c = clock();
  let s = listenerStatus(root, { now: c.now, isAlive: alive });
  assert.equal(s.listener, "none");
  assert.equal(s.spawn, true);
  beat(root, c);
  c.t += 360_000;
  s = listenerStatus(root, { now: c.now, isAlive: alive });
  assert.equal(s.listener, "alive");
  assert.equal(s.id, "jen-aaaaaaaa");
  assert.equal(s.spawn, false);
  c.t += 1;
  assert.equal(listenerStatus(root, { now: c.now, isAlive: alive }).listener, "stale");
  beat(root, c, { pid: 999 });
  assert.equal(listenerStatus(root, { now: c.now, isAlive: alive }).listener, "stale");
});

test("status: a closed studio never asks for a spawn; a launcher session is the live listener", () => {
  const closed = listenerStatus(project({ host: false }), { isAlive: alive });
  assert.equal(closed.studio, "closed");
  assert.equal(closed.spawn, false);
  const l = listenerStatus(project({ channelLinks: [{ session: "S", claudePid: 5 }] }), {
    isAlive: alive,
  });
  assert.equal(l.listener, "alive");
  assert.equal(l.kind, "launcher");
  assert.equal(l.spawn, false);
  assert.match(l.line, /launcher session/);
});

function listen(root, c, messagesAt = Infinity, over = {}) {
  let reads = 0;
  const read = async () => {
    reads++;
    return { ok: true, messages: c.t >= messagesAt ? [{ chat_id: "chat_1", text: "hi" }] : [] };
  };
  const sleep = async (ms) => {
    c.t += ms;
  };
  const fn = createListen({ read, root, now: c.now, sleep, isAlive: alive, pid: 222, ...over });
  return { fn, reads: () => reads };
}

test("long-poll returns early on a message and times out cleanly", async () => {
  const root = project();
  const c = clock();
  const early = listen(root, c, c.t + 5_000);
  const r = await early.fn({ listener: "jen", wait_ms: 60_000 });
  assert.equal(r.messages.length, 1);
  assert.match(r.listener_id, /^jen-[a-f0-9]{8}$/);
  assert.ok(early.reads() <= 7, "returned at the first message, not the end of the wait");
  let rec = readListener(root);
  assert.equal(rec.state, "handling");
  assert.equal(rec.ttlMs, HANDLING_TTL_MS);

  const start = c.t;
  const idle = listen(root, c);
  const r2 = await idle.fn({ listener: r.listener_id, wait_ms: 30_000 });
  assert.deepEqual(r2.messages, []);
  assert.equal(r2.waited_ms, 30_000);
  assert.ok(c.t - start >= 30_000 && c.t - start < 32_000);
  rec = readListener(root);
  assert.equal(rec.state, "waiting");
  assert.equal(rec.ttlMs, 30_000 + LISTENER_SLACK_MS);
  // a plain chat_read wait is capped
  const capped = listen(root, c, Infinity, { root: null });
  const t0 = c.t;
  await capped.fn({ wait_ms: 10 * WAIT_MAX_MS });
  assert.ok(c.t - t0 <= WAIT_MAX_MS + 1_000);
});

test("listener mode stops on a closed studio, a launcher session, a duplicate and the idle cap", async () => {
  const c = clock();
  assert.equal(
    (await listen(project({ host: false }), c).fn({ listener: "jen" })).reason,
    "studio-closed",
  );
  const launch = project({ channelLinks: [{ session: "S", claudePid: 5 }] });
  assert.equal((await listen(launch, c).fn({ listener: "jen" })).reason, "launcher-session");

  const root = project();
  beat(root, c);
  const dup = await listen(root, c).fn({ listener: "jen", wait_ms: 1000 });
  assert.equal(dup.stop, true);
  assert.equal(dup.reason, "duplicate");
  assert.equal(dup.live_listener, "jen-aaaaaaaa");

  beat(root, c, { idleSince: new Date(c.t - IDLE_CAP_MS).toISOString() });
  const idle = await listen(root, c).fn({ listener: "jen-aaaaaaaa", wait_ms: 1000 });
  assert.equal(idle.reason, "idle-cap");
  assert.equal(readListener(root), null, "the record is cleared");
  assert.equal((await listen(root, c).fn({ listener: "bogus" })).reason, "bad-listener");
});

test("the main session's plain chat_read reads nothing while its own process's listener lives", async () => {
  const root = project();
  const c = clock();
  beat(root, c);
  const same = listen(root, c, 0);
  const r = await same.fn({});
  assert.deepEqual(r.messages, []);
  assert.equal(r.listener, "jen-aaaaaaaa");
  assert.equal(same.reads(), 0);
  const other = listen(root, c, 0, { pid: 333 });
  assert.equal((await other.fn({})).messages.length, 1, "another session's link still reads");
});

const spawn = (prompt) => ({
  tool_name: "Agent",
  tool_input: { subagent_type: "jen", prompt, run_in_background: true },
});

test("gate: denies a second STUDIO-LISTENER spawn, allows when none or stale, fails open", () => {
  const root = project();
  const c = clock();
  const status = (r) => listenerStatus(r, { now: c.now, isAlive: alive });
  const p = spawn("STUDIO-LISTENER\nRun your Studio listener mode.");
  assert.equal(decide(p, { root, status }).block, false, "none → allow");
  beat(root, c);
  const d = decide(p, { root, status });
  assert.equal(d.block, true);
  assert.match(d.reason, /jen-aaaaaaaa/);
  c.t += 400_000;
  assert.equal(decide(p, { root, status }).block, false, "stale → allow");
  const launch = project({ channelLinks: [{ session: "S", claudePid: 5 }] });
  assert.match(decide(p, { root: launch, status }).reason, /launcher session/);
  // the marker must be a whole line outside a fence
  assert.equal(decide(spawn("see STUDIO-LISTENER docs"), { root: launch, status }).block, false);
  assert.equal(decide(spawn("```\nSTUDIO-LISTENER\n```"), { root: launch, status }).block, false);
  const broken = decide(p, {
    root,
    status: () => {
      throw new Error("x");
    },
  });
  assert.equal(broken.block, false);
  assert.equal(broken.warn, true);
  assert.match(broken.reason, /fail open/);
});

test("open flow: studio_open answers the listener status; the CLI prints it and the spawn call", async () => {
  const root = project({ hostPid: process.pid });
  const ok = { structuredContent: { opened: true, tab: "keys" }, content: [] };
  const call = withListenerStatus(async () => ok, root, { isAlive: alive });
  const r = await call("studio_open", {});
  assert.equal(r.structuredContent.listener.spawn, true);
  assert.equal(JSON.parse(r.content[0].text).listener.listener, "none");
  const other = await call("studio_state", {});
  assert.equal(other, ok);

  let text = "";
  const out = { write: (s) => (text += s) };
  run(["spawn"], { root, out });
  const spawned = JSON.parse(text);
  assert.equal(spawned.spawn, true);
  assert.equal(spawned.agent.subagent_type, "jen");
  assert.equal(spawned.agent.run_in_background, true);
  assert.match(spawned.agent.prompt, /^STUDIO-LISTENER\n/);
  text = "";
  run(["status"], { root, out });
  assert.match(text, /studio listener: no listener/);
});
