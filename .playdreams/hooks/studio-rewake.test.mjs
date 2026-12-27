// studio-rewake (Stop, asyncRewake): the fast exit, the own-session filter, the single-poller guard,
// the cap, no message text in output, and an unreadable index. Every wait runs on an injected clock.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { INBOX_INDEX_REL } from "../scripts/lib/studio-inbox-context.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import {
  HOST_LOSS_MS,
  isDedicatedJen,
  poll,
  REWAKE_REL,
  rearmAtCap,
  reconnectLine,
  shouldPoll,
} from "./studio-rewake.mjs";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "studio-rewake.mjs");
const STUDIO = ".playdreams/var/state/studio";
const S1 = "11111111-aaaa-4bbb-8ccc-000000000001";
const S2 = "22222222-aaaa-4bbb-8ccc-000000000002";
const DEAD = 4_000_000_001;

function put(root, rel, data) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof data === "string" ? data : JSON.stringify(data));
}
/** A project; `host` = the host pid (null: no studio at all), `index`, `config` as written. */
const REWAKE_ENTRY = {
  type: "command",
  command: 'node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/studio-rewake.mjs"',
  asyncRewake: true,
  timeout: 600,
};
const settingsWith = (...entries) => ({ hooks: { Stop: [{ matcher: "", hooks: entries }] } });
function project({ host = process.pid, index, config, settings } = {}) {
  const root = makeTempDir("studio-rewake-");
  put(root, ".claude/settings.json", settings ?? settingsWith(REWAKE_ENTRY));
  if (host !== null) {
    put(root, `${STUDIO}/host.json`, { protocol: 2, nonce: "n1", pid: host, port: 1 });
  }
  if (index !== undefined) put(root, INBOX_INDEX_REL, index);
  if (config) put(root, ".playdreams/config.json", config);
  return root;
}
const env = (root) => ({ CLAUDE_PROJECT_DIR: root });
// No CLAUDE_PID in these envs: pass claudePid explicitly so the fast check never walks the real
// process table.
const realShouldPoll = shouldPoll;
const shouldPollT = (p, o = {}) => realShouldPoll(p, { claudePid: null, ...o });
const tree = (dir) => readdirSync(dir, { recursive: true }).map(String).sort();
/** An injected clock: sleep advances it; `sleeps` counts the waits. */
function clock() {
  const c = { t: 0, sleeps: 0 };
  c.now = () => c.t;
  c.sleep = async (ms) => {
    c.sleeps++;
    c.t += ms;
  };
  return c;
}
const run = (root, o = {}) => {
  const c = clock();
  return poll({ root, session: S1, now: c.now, sleep: c.sleep, ...o }).then((r) => ({ ...r, c }));
};

test("no studio: the fast check says no and writes nothing", () => {
  const root = project({ host: null });
  const before = tree(root);
  assert.equal(shouldPollT({ session_id: S1 }, { env: env(root) }), null);
  assert.deepEqual(tree(root), before, "no file or directory created");
});

test("a dead host pid, another protocol's record or a bad session id is no poll", () => {
  assert.equal(shouldPollT({ session_id: S1 }, { env: env(project({ host: DEAD })) }), null);
  const old = project({ host: null });
  put(old, `${STUDIO}/host.json`, { protocol: 1, nonce: "n1", pid: process.pid, port: 1 });
  assert.equal(shouldPollT({ session_id: S1 }, { env: env(old) }), null, "protocol 1 record");
  const live = project();
  for (const id of [undefined, "", "a b", "x".repeat(200)])
    assert.equal(shouldPollT({ session_id: id }, { env: env(live) }), null, String(id));
  assert.deepEqual(shouldPollT({ session_id: S1 }, { env: env(live) }), {
    root: live,
    session: S1,
    claudePid: null,
  });
});

test("registered without asyncRewake (it would block the turn end): no poll", () => {
  const ok = (settings) =>
    Boolean(shouldPollT({ session_id: S1 }, { env: env(project({ settings })) }));
  assert.equal(ok(undefined), true, "stock registration polls");
  const { asyncRewake: _drop, ...sync } = REWAKE_ENTRY;
  assert.equal(ok(settingsWith(sync)), false, "flag dropped: synchronous, so never wait");
  assert.equal(ok(settingsWith(REWAKE_ENTRY, sync)), false, "one sync registration blocks");
  assert.equal(ok({}), false, "not registered in the project settings");
  assert.equal(ok("{ not json"), false, "unreadable settings: fail closed");
  const local = project();
  put(local, ".claude/settings.local.json", settingsWith(sync));
  assert.equal(shouldPollT({ session_id: S1 }, { env: env(local) }), null, "a local sync copy too");
});

test("PLAYDREAMS_STUDIO_WAKE=0: no wait after a turn; unset or any other value still waits", () => {
  const root = project();
  const ask = (extra) => shouldPollT({ session_id: S1 }, { env: { ...env(root), ...extra } });
  // cmd's `set X=0 && claude -p` keeps the space before &&
  for (const v of ["0", "0 "])
    assert.equal(ask({ PLAYDREAMS_STUDIO_WAKE: v }), null, `value "${v}"`);
  for (const v of [undefined, "", "1", "true"])
    assert.ok(ask({ PLAYDREAMS_STUDIO_WAKE: v }), `value ${JSON.stringify(v)}`);
});

test("PLAYDREAMS_STUDIO_WAKE=0: the real hook ends at once while the studio is live", () => {
  const root = project({ index: { claimable: [], boundSessions: [] } });
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: S1, hook_event_name: "Stop" }),
    env: {
      ...spawnEnvForTests(),
      ...env(root),
      CLAUDE_PID: String(process.pid),
      PLAYDREAMS_STUDIO_WAKE: "0",
    },
    encoding: "utf8",
    timeout: 20_000, // without the switch it waits for hours, so this timeout is the failure
    windowsHide: true,
  });
  assert.equal(r.error, undefined);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
});

test("leftover generation files from before protocol 2 are no host", () => {
  const root = project({ host: null });
  put(root, `${STUDIO}/host.gen-4.lock`, { generation: 4, pid: process.pid });
  put(root, `${STUDIO}/host.gen-4.json`, { generation: 4, pid: process.pid });
  assert.equal(shouldPollT({ session_id: S1 }, { env: env(root) }), null);
});

test("channel push: a push-proven session still waits (an unconfirmed push wakes it later)", () => {
  const index = { claimable: [], boundSessions: [S1], pushProven: [S1] };
  const on = project({ index, config: { studio: { channelPush: true } } });
  assert.ok(shouldPollT({ session_id: S1 }, { env: env(on) }), "proven: still polls");
  assert.ok(shouldPollT({ session_id: S2 }, { env: env(on) }), "not proven: poll");
});

test("a message for this session wakes it; another session's message never does", async () => {
  const mine = project({
    index: { claimable: [{ chatId: "c1", targetSession: S1 }], boundSessions: [S1] },
  });
  assert.equal((await run(mine)).outcome, "woke");
  const unbound = project({ index: { claimable: [{ chatId: "c1" }], boundSessions: [] } });
  assert.equal((await run(unbound)).outcome, "woke", "unbound message, unbound session");
  for (const index of [
    { claimable: [{ chatId: "c1", targetSession: S2 }], boundSessions: [S2] },
    { claimable: [{ chatId: "c1" }], boundSessions: [S1] },
  ]) {
    const r = await run(project({ index }), { capMs: 5_000 });
    assert.equal(r.outcome, "cap", JSON.stringify(index));
  }
});

test("the cap follows studio.wakeHours (0.15 h = 540 s) without waiting for real", async () => {
  const root = project({
    index: { claimable: [], boundSessions: [] },
    config: { studio: { wakeHours: 0.15 } },
  });
  // "Without waiting for real", proven without a wall clock (a real-time bound failed under
  // full-suite load: ~1,080 polls of real fs reads): every wait went through the injected sleep,
  // and the hook module armed no real timer while it ran.
  const real = [];
  const saved = { setTimeout, setInterval, setImmediate };
  for (const k of Object.keys(saved))
    globalThis[k] = (...a) => {
      if (/hooks[\\/]studio-rewake\.mjs/.test(new Error().stack ?? "")) real.push(k);
      return saved[k](...a);
    };
  let r;
  try {
    r = await run(root);
  } finally {
    Object.assign(globalThis, saved);
  }
  assert.equal(r.outcome, "cap");
  assert.equal(r.c.t, 540_000);
  assert.ok(r.c.sleeps > 100 && r.c.sleeps <= 1_080, `polled ${r.c.sleeps} times`);
  assert.deepEqual(real, [], "no real timer armed by the poller");
  assert.deepEqual(readdirSync(join(root, REWAKE_REL)), [], "its pidfile is removed");
});

test("a message arriving mid-wait wakes it on the next tick", async () => {
  const root = project({ index: { claimable: [], boundSessions: [] } });
  const c = clock();
  const sleep = async (ms) => {
    await c.sleep(ms);
    if (c.t === 3_000) put(root, INBOX_INDEX_REL, { claimable: [{ chatId: "c9" }] });
  };
  const r = await poll({ root, session: S1, now: c.now, sleep });
  assert.equal(r.outcome, "woke");
  assert.ok(c.t <= 4_000, `woke at ${c.t} ms`);
});

test("one poller per session: a live pidfile wins, a stale one is taken over", async () => {
  const index = { claimable: [{ chatId: "c1" }], boundSessions: [] };
  const busy = project({ index });
  put(busy, `${REWAKE_REL}/${S1}.pid`, "4242");
  const isAlive = (pid) => pid === 4242 || pid === process.pid;
  assert.equal((await run(busy, { isAlive })).outcome, "busy");
  assert.equal(readFileSync(join(busy, REWAKE_REL, `${S1}.pid`), "utf8"), "4242", "untouched");
  const stale = project({ index });
  put(stale, `${REWAKE_REL}/${S1}.pid`, String(DEAD));
  assert.equal((await run(stale)).outcome, "woke");
  assert.equal(existsSync(join(stale, REWAKE_REL, `${S1}.pid`)), false, "own pidfile removed");
  const other = project({ index });
  put(other, `${REWAKE_REL}/${S2}.pid`, "4242");
  assert.equal((await run(other, { isAlive })).outcome, "woke", "S2's poller is not S1's");
});

test("a poller whose pidfile was taken over stops", async () => {
  const root = project({ index: { claimable: [], boundSessions: [] } });
  const c = clock();
  const sleep = async (ms) => {
    await c.sleep(ms);
    if (c.t === 2_000) put(root, `${REWAKE_REL}/${S1}.pid`, "4242");
  };
  const r = await poll({ root, session: S1, now: c.now, sleep, isAlive: () => true });
  assert.equal(r.outcome, "superseded");
  assert.equal(readFileSync(join(root, REWAKE_REL, `${S1}.pid`), "utf8"), "4242", "not removed");
});

test("the same message wakes a session once, a new one wakes it again", async () => {
  const root = project({ index: { claimable: [{ chatId: "c1" }], boundSessions: [] } });
  assert.equal((await run(root)).outcome, "woke");
  assert.equal((await run(root, { capMs: 5_000 })).outcome, "cap", "c1 already woke it");
  put(root, INBOX_INDEX_REL, { claimable: [{ chatId: "c1" }, { chatId: "c2" }] });
  assert.equal((await run(root)).outcome, "woke");
});

test("a missing or half-written index never throws: it keeps waiting", async () => {
  for (const index of [undefined, '{"claimable": [', "null", '{"claimable": 3}']) {
    const r = await run(project({ index }), { capMs: 3_000 });
    assert.equal(r.outcome, "cap", String(index));
  }
});

test("a host gone for HOST_LOSS_MS ends the wait; one back in time does not", async () => {
  const root = project({ index: { claimable: [], boundSessions: [] } });
  let alive = true;
  const c = clock();
  const sleep = async (ms) => {
    await c.sleep(ms);
    if (c.t === 4_000) alive = false;
  };
  const isAlive = () => alive;
  const r = await poll({ root, session: S1, now: c.now, sleep, isAlive });
  assert.equal(r.outcome, "host-gone");
  assert.ok(c.t >= HOST_LOSS_MS && c.t <= HOST_LOSS_MS + 30_000, String(c.t));
  // The host comes back after 5 min: the wait goes on to the cap.
  const c2 = clock();
  let up = true;
  const sleep2 = async (ms) => {
    await c2.sleep(ms);
    if (c2.t === 4_000) up = false;
    if (c2.t >= 300_000) up = true;
  };
  const isUp = () => up;
  const o = { root, session: S1, now: c2.now, sleep: sleep2, isAlive: isUp, capMs: 1_200_000 };
  assert.equal((await poll(o)).outcome, "cap");
});

test("a new host wakes the dedicated Jen to reconnect (restart and cold start); others wait on", async () => {
  const root = project({ index: { claimable: [], boundSessions: [] } });
  const c = clock();
  const sleep = async (ms) => {
    await c.sleep(ms);
    if (c.t === 20_000)
      put(root, `${STUDIO}/host.json`, { protocol: 2, nonce: "n2", pid: process.pid, port: 1 });
  };
  const o = { root, session: S1, now: c.now, sleep, isAlive: () => true, capMs: 120_000 };
  assert.equal((await poll({ ...o, reconnect: true })).outcome, "host-new");
  assert.equal(reconnectLine(S1).includes(`chat_read {session: ${S1}}`), true);
  const c2 = clock();
  const o2 = { ...o, now: c2.now, sleep: c2.sleep, reconnect: false };
  put(root, `${STUDIO}/host.json`, { protocol: 2, nonce: "n1", pid: process.pid, port: 1 });
  const s2 = async (ms) => {
    await c2.sleep(ms);
    if (c2.t === 20_000)
      put(root, `${STUDIO}/host.json`, { protocol: 2, nonce: "n3", pid: process.pid, port: 1 });
  };
  assert.equal((await poll({ ...o2, sleep: s2 })).outcome, "cap", "a non-Jen session waits on");
  const cold = project({ host: null, index: { claimable: [], boundSessions: [] } });
  const c3 = clock();
  const sleep3 = async (ms) => {
    await c3.sleep(ms);
    if (c3.t === 20_000)
      put(cold, `${STUDIO}/host.json`, { protocol: 2, nonce: "n9", pid: process.pid, port: 1 });
  };
  const o3 = {
    root: cold,
    session: S1,
    now: c3.now,
    sleep: sleep3,
    isAlive: () => true,
    capMs: 120_000,
  };
  assert.equal((await poll({ ...o3, reconnect: true })).outcome, "host-new");
});

const hook = (root, payload) =>
  spawnSync(process.execPath, [HOOK], {
    windowsHide: true,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: root, CLAUDE_PID: String(process.pid) },
    timeout: 30_000,
  });

test("process: no studio exits 0 at once, silent, writing nothing", () => {
  const root = project({ host: null });
  const before = tree(root);
  const r = hook(root, { session_id: S1, hook_event_name: "Stop" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout + r.stderr, "");
  assert.deepEqual(tree(root), before);
});

test("process: a waiting message exits 2 naming chat_read, never the message text", () => {
  const secret = "ARTIST-SECRET-TEXT-7f3a";
  const root = project({
    index: { claimable: [{ chatId: "c1", targetSession: S1, text: secret }], boundSessions: [S1] },
  });
  put(root, `${STUDIO}/chat/messages.jsonl`, `${JSON.stringify({ chatId: "c1", text: secret })}\n`);
  const r = hook(root, { session_id: S1, hook_event_name: "Stop" });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr.trim().split("\n").length, 1, "one line");
  assert.match(r.stderr, new RegExp(`chat_read \\{session: ${S1}\\}`));
  assert.ok(!r.stderr.includes(secret) && !r.stdout.includes(secret));
});

test("the hook spawns nothing and loads only builtins and light libs", () => {
  const src = readFileSync(HOOK, "utf8");
  assert.doesNotMatch(src, /node:child_process|\b(spawn|exec|execFile|fork)(Sync)?\(/);
  const specs = [...src.matchAll(/^import [^;]*?from "([^"]+)";/gms)].map((m) => m[1]);
  assert.ok(specs.length > 2, "imports are enumerable");
  const allowed = [
    "../scripts/entrypoint.mjs",
    "../scripts/lib/claude-pid.mjs",
    "../scripts/lib/studio-host-live.mjs",
    "../scripts/lib/studio-inbox-context.mjs",
    "../scripts/lib/studio-jen-state.mjs",
    "../scripts/lib/studio-listener.mjs",
    "../scripts/playdreams-mcp/config.mjs",
    "./studio-rewake-lock.mjs",
    "./studio-rewake-wait.mjs",
  ];
  assert.deepEqual(
    specs.filter((s) => !s.startsWith("node:") && !allowed.includes(s)),
    [],
  );
});

test("a live background Jen listener holds the wake; a dead one does not", async () => {
  const root = project({ index: { claimable: [{ chatId: "c1" }], boundSessions: [] } });
  const rec = { id: "jen-aaaaaaaa", pid: process.pid, state: "waiting", ttlMs: 360_000 };
  put(root, `${STUDIO}/listener.json`, { ...rec, lastSeen: new Date(0).toISOString() });
  assert.equal((await run(root, { capMs: 5_000 })).outcome, "cap", "the listener claims it");
  put(root, INBOX_INDEX_REL, { claimable: [{ chatId: "c2" }], boundSessions: [] });
  put(root, `${STUDIO}/listener.json`, { ...rec, pid: DEAD, lastSeen: new Date(0).toISOString() });
  assert.equal((await run(root)).outcome, "woke");
});

test("the verified dedicated Jen waits with no host yet and re-arms at the cap; nobody else does", () => {
  const root = project({ host: null });
  const cred = "c".repeat(64);
  put(root, `${STUDIO}/jen/session.json`, {
    v: 1,
    generation: 4,
    history: [],
    active: { generation: 4, credentialHash: createHash("sha256").update(cred).digest("hex") },
  });
  const jen = { CLAUDE_PROJECT_DIR: root, PLAYDREAMS_STUDIO_LAUNCH: `4.${cred}` };
  assert.equal(isDedicatedJen(root, jen), true);
  assert.ok(shouldPollT({ session_id: S1 }, { env: jen }), "cold start: Jen waits for the host");
  const off = { ...jen, PLAYDREAMS_STUDIO_WAKE: "0" };
  assert.ok(
    shouldPollT({ session_id: S1 }, { env: off }),
    "an inherited off switch never mutes her",
  );
  assert.equal(shouldPollT({ session_id: S1 }, { env: env(root) }), null, "others exit");
  assert.equal(rearmAtCap(root, jen), true);
  const forged = { ...jen, PLAYDREAMS_STUDIO_LAUNCH: `4.${"d".repeat(64)}` };
  assert.equal(isDedicatedJen(root, forged), false);
  assert.equal(rearmAtCap(root, forged), false);
  assert.equal(
    rearmAtCap(root, { ...jen, PLAYDREAMS_STUDIO_LAUNCH: `3.${cred}` }),
    false,
    "old gen",
  );
  put(root, ".playdreams/config.json", { studio: { jen: { rearmAtCap: false } } });
  assert.equal(rearmAtCap(root, jen), false);
});

test("a message the listener held is not marked woke: it wakes once the listener dies", async () => {
  const root = project({ index: { claimable: [{ chatId: "c1" }], boundSessions: [] } });
  const rec = { id: "jen-aaaaaaaa", pid: process.pid, state: "waiting", ttlMs: 360_000 };
  put(root, `${STUDIO}/listener.json`, { ...rec, lastSeen: new Date(0).toISOString() });
  assert.equal((await run(root, { capMs: 5_000 })).outcome, "cap");
  put(root, `${STUDIO}/listener.json`, { ...rec, pid: DEAD, lastSeen: new Date(0).toISOString() });
  assert.equal((await run(root)).outcome, "woke", "c1 was never written to the woke ledger");
});
