// Races in the dedicated Jen session: a half-written lock is never stolen, a close during the
// wrapper's awaits cancels the launch, and headless tmux sessions are unique per repository.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runWrapper } from "../studio-jen-run.mjs";
import { readLeases, writeLease } from "./proc-lease.mjs";
import { studioHomeOf } from "./studio-host-live.mjs";
import { CLAUDE_KIND, jenClose, jenOpen, WRAPPER_KIND } from "./studio-jen.mjs";
import { jenDir, LOCK_STALE_MS, readState, withLock } from "./studio-jen-state.mjs";
import { CLOSED_EXIT } from "./terminal-script.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const tmp = () => makeTempDir("jen-race-");
const resolve = (c) => (c === "xterm" || c === "tmux" ? `/abs/${c}` : null);
const okSpawn = () => () => {
  const c = new EventEmitter();
  c.unref = () => {};
  setImmediate(() => c.emit("spawn"));
  return c;
};
const deferred = () => {
  let res;
  const p = new Promise((r) => (res = r));
  return { p, res };
};
const killedClose = async () => ({ verdict: "owned", killed: true });
const leasesOf = (root, kind) => readLeases(studioHomeOf(root), { kind }).leases;

/** An opened Jen with a pending ticket; → its ticket id. */
async function openForWrapper(root) {
  const o = await jenOpen(root, {
    config: {},
    platform: "linux",
    env: { DISPLAY: ":0" },
    resolve,
    spawnImpl: okSpawn(),
  });
  assert.equal(o.ok, true, o.error);
  return readState(root).state.pending.ticketId;
}

test("a lock paused right after its exclusive create keeps a second writer out", () => {
  const root = tmp();
  try {
    let inner = null;
    const outer = withLock(root, () => ({ result: "A" }), {
      afterCreate: () => {
        inner = withLock(root, () => ({ result: "B" }));
      },
    });
    assert.equal(outer.ok, true);
    assert.match(inner.error, /busy/, "the empty, just-created lock is not stolen");
    const lock = join(jenDir(root), "lock");
    const later = () => Date.now() + LOCK_STALE_MS + 1_000;
    for (const text of ["", "{half", '{"x":1}']) {
      writeFileSync(lock, text);
      assert.match(withLock(root, () => ({})).error, /busy/, `fresh ${JSON.stringify(text)}`);
      assert.equal(withLock(root, () => ({}), { now: later }).ok, true, "taken once stale");
    }
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: "2000-01-01T00:00:00Z" }));
    assert.match(withLock(root, () => ({}), { now: later }).error, /busy/, "live holder kept");
    assert.equal(withLock(root, () => ({}), { isAlive: () => false }).ok, true, "dead holder");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a close during the wrapper's identity lookup cancels the launch", async () => {
  const root = tmp();
  try {
    const ticket = await openForWrapper(root);
    const gate = deferred();
    let launched = false;
    const running = runWrapper(ticket, {
      root,
      identityOf: async () => {
        await gate.p;
        return "linux:b:0";
      },
      launch: async () => {
        launched = true;
        return 0;
      },
      log: () => {},
    });
    await new Promise((r) => setTimeout(r, 20));
    const closed = await jenClose(root, { closeFn: killedClose });
    assert.equal(closed.ok, true);
    gate.res();
    assert.equal(await running, CLOSED_EXIT);
    assert.equal(launched, false, "claude never starts after a close");
    assert.deepEqual(leasesOf(root, WRAPPER_KIND), [], "no wrapper lease written");
    assert.equal(readState(root).state.active, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a close during the claude lease capture kills the child it would have orphaned", async () => {
  const root = tmp();
  try {
    const ticket = await openForWrapper(root);
    const captured = deferred();
    const exited = deferred();
    const child = new EventEmitter();
    child.pid = 4343;
    child.kill = () => exited.res(143);
    const running = runWrapper(ticket, {
      root,
      identityOf: async () => "linux:b:0",
      launch: async ({ onChild }) => {
        onChild(child);
        return exited.p;
      },
      capture: async (c, { root: r, kind, id }) => {
        await captured.p;
        const lease = { v: 1, kind, id, pid: c.pid, identity: "linux:b:1", group: false };
        writeLease(r, lease);
        return { written: true, lease };
      },
      log: () => {},
    });
    await new Promise((r) => setTimeout(r, 20));
    const closed = await jenClose(root, { closeFn: killedClose });
    assert.equal(closed.ok, true);
    captured.res();
    assert.equal(await running, CLOSED_EXIT, "the killed child ends the wrapper as closed");
    assert.deepEqual(leasesOf(root, CLAUDE_KIND), [], "the late claude lease is removed");
    assert.equal(readState(root).state.active, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A fake tmux: `new-session -s <name>` exits 1 when the name exists on this "server". */
const tmuxServer = (sessions, seen) => (_file, args) => {
  const c = new EventEmitter();
  c.unref = () => {};
  const name = args[args.indexOf("-s") + 1];
  seen.push(name);
  const taken = sessions.has(name);
  sessions.add(name);
  setImmediate(() => {
    c.emit("spawn");
    c.emit("exit", taken ? 1 : 0, null);
  });
  return c;
};

test("headless tmux: two repositories get distinct sessions; a taken name is a failure", async () => {
  const a = tmp();
  const b = tmp();
  try {
    const sessions = new Set();
    const seen = [];
    const o = { config: {}, platform: "linux", env: {}, resolve };
    const ra = await jenOpen(a, { ...o, spawnImpl: tmuxServer(sessions, seen) });
    const rb = await jenOpen(b, { ...o, spawnImpl: tmuxServer(sessions, seen) });
    assert.equal(ra.ok, true, ra.error);
    assert.equal(rb.ok, true, rb.error);
    assert.equal(ra.terminal, "tmux");
    assert.notEqual(seen[0], seen[1], "per-repository session names");
    for (const n of seen) assert.match(n, /^playdreams-jen-[0-9a-f]{12}-g1$/);
    const taken = new Set(["x"]);
    const always = (_f, args) => {
      taken.add(args[args.indexOf("-s") + 1]);
      return tmuxServer(taken, [])(_f, args);
    };
    await jenClose(a, { closeFn: killedClose });
    const again = await jenOpen(a, { ...o, spawnImpl: always });
    assert.equal(again.ok, false, "a tmux client that exits non-zero is not success");
    assert.match(again.error, /tmux exited 1/);
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});
