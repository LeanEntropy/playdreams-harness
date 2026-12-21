// The dedicated Jen session core: state/lock/ticket, open (dry run and a mocked terminal), the
// wrapper with a mocked launcher, session tracking, close through mocked leases. Nothing real is
// spawned or killed.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runWrapper } from "../studio-jen-run.mjs";
import { recordMode } from "./permission-mode.mjs";
import { writeLease } from "./proc-lease.mjs";
import { CLAUDE_KIND, jenClose, jenOpen, jenStatus, START_PROMPT } from "./studio-jen.mjs";
import { jenDir, readState, takeTicket, withLock, writeTicket } from "./studio-jen-state.mjs";
import { trackSessionStart } from "./studio-jen-track.mjs";
import { CLOSED_EXIT } from "./terminal-script.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const tmp = () => makeTempDir("jen-");
const okSpawn = (calls) => (file, args, opts) => {
  calls.push({ file, args, opts });
  const c = new EventEmitter();
  c.unref = () => {};
  setImmediate(() => c.emit("spawn"));
  return c;
};
const resolve = (c) => (c === "wt.exe" || c === "osascript" || c === "xterm" ? `/abs/${c}` : null);
const ENV = { DISPLAY: ":0", SystemRoot: "C:\\Windows" };

test("lock: a live holder blocks, a dead one is taken over; CAS and corrupt state change nothing", () => {
  const root = tmp();
  try {
    assert.equal(withLock(root, (s) => ({ state: { ...s, generation: 1 } })).ok, true);
    writeFileSync(join(jenDir(root), "lock"), JSON.stringify({ pid: process.pid }));
    assert.match(withLock(root, () => ({})).error, /busy/);
    writeFileSync(join(jenDir(root), "lock"), JSON.stringify({ pid: 4_000_000_001 }));
    assert.equal(withLock(root, () => ({})).ok, true, "a dead holder's lock is taken over");
    assert.match(withLock(root, () => ({}), { expect: 0 }).error, /changed meanwhile/);
    writeFileSync(join(jenDir(root), "session.json"), "{oops");
    assert.match(withLock(root, () => ({ state: {} })).error, /nothing was changed.*corrupt/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tickets are one-use and expire", () => {
  const root = tmp();
  try {
    const t = writeTicket(root, { generation: 1 }, { now: () => 0 });
    assert.equal(takeTicket(root, t.id, { now: () => 1 }).credential, t.credential);
    assert.match(takeTicket(root, t.id).error, /no such ticket/);
    const old = writeTicket(root, { generation: 1 }, { now: () => 0 });
    assert.match(takeTicket(root, old.id, { now: () => 200_000 }).error, /expired/);
    assert.match(takeTicket(root, "../../x").error, /not a ticket id/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dry run writes nothing and shows argv, mode and the terminal plan", async () => {
  const root = tmp();
  try {
    recordMode(root, 900, "bypassPermissions");
    const r = await jenOpen(root, {
      caller: { claudePid: 900 },
      dryRun: true,
      config: {},
      platform: "linux",
      env: ENV,
      resolve,
    });
    assert.equal(r.ok, true);
    assert.equal(r.push, false, "push is off unless the project turned it on");
    assert.equal(r.permission.mode, "acceptEdits", "bypass is never matched without allowBypass");
    assert.match(r.argv[0], /^--session-id=[0-9a-f-]{36}$/);
    assert.deepEqual(r.argv.slice(-2), ["--permission-mode=acceptEdits", START_PROMPT]);
    assert.equal(r.terminal.candidates[0].name, "xterm");
    assert.deepEqual(
      readdirSync(root).filter((n) => n !== ".playdreams"),
      [],
    );
    assert.ok(!existsSync(jenDir(root)) || !existsSync(join(jenDir(root), "session.json")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("open → wrapper → track → close, end to end with mocks", async () => {
  const root = tmp();
  try {
    const calls = [];
    const opened = await jenOpen(root, {
      config: {},
      platform: "linux",
      env: ENV,
      resolve,
      spawnImpl: okSpawn(calls),
    });
    assert.equal(opened.ok, true, opened.error);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.detached, true);
    assert.equal(calls[0].opts.shell, false);
    assert.equal(jenStatus(root).state, "starting");
    assert.equal(
      (
        await jenOpen(root, {
          config: {},
          platform: "linux",
          env: ENV,
          resolve,
          spawnImpl: okSpawn(calls),
        })
      ).already,
      true,
    );
    const ticketId = readState(root).state.pending.ticketId;
    let launchEnv = null;
    let finish;
    const launched = new Promise((r) => (finish = r));
    const launch = async ({ argv, channel, extraEnv, onChild }) => {
      assert.equal(channel, false);
      assert.match(argv[0], /^--session-id=/);
      launchEnv = extraEnv;
      onChild({ pid: 4242 });
      await launched;
      return 0;
    };
    const capture = async (child, { root: r, kind, id }) => {
      const lease = { v: 1, kind, id, pid: child.pid, identity: "linux:b:1", group: false };
      writeLease(r, lease);
      return { written: true, lease };
    };
    const running = runWrapper(ticketId, {
      root,
      launch,
      capture,
      identityOf: async () => "linux:b:0",
    });
    await new Promise((r) => setTimeout(r, 50));
    const [gen, cred] = launchEnv.PLAYDREAMS_STUDIO_LAUNCH.split(".");
    assert.equal(Number(gen), opened.generation);
    assert.equal(
      jenStatus(root, { check: () => "owned" }).state,
      "waiting",
      "up, not yet verified",
    );
    const brief = await trackSessionStart(
      root,
      { session_id: "sess-2", transcript_path: "/t.jsonl", source: "clear" },
      { env: launchEnv },
    );
    assert.match(brief, /dedicated Art Studio session/);
    assert.equal(readState(root).state.observed.sessionId, "sess-2");
    const forged = { PLAYDREAMS_STUDIO_LAUNCH: `${gen}.${"0".repeat(64)}` };
    assert.equal(
      await trackSessionStart(root, { session_id: "x", source: "startup" }, { env: forged }),
      "",
    );
    assert.equal(cred.length, 64);
    assert.equal(jenStatus(root, { check: () => "owned" }).state, "live");
    const killed = [];
    const closed = await jenClose(root, {
      closeFn: async (l) => {
        killed.push(l.kind);
        return { verdict: "owned", killed: true };
      },
    });
    assert.equal(closed.ok, true);
    assert.equal(killed[0], CLAUDE_KIND, "the claude child first");
    finish();
    assert.equal(await running, CLOSED_EXIT, "a requested close ends the tab without a pause");
    assert.equal(jenStatus(root).state, "exited");
    assert.equal(readState(root).state.history.at(-1).sessionId, "sess-2");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a superseded or replayed ticket starts nothing", async () => {
  const root = tmp();
  try {
    await jenOpen(root, {
      config: {},
      platform: "linux",
      env: ENV,
      resolve,
      spawnImpl: okSpawn([]),
    });
    const first = readState(root).state.pending.ticketId;
    withLock(root, (s) => ({ state: { ...s, generation: s.generation + 1 } }));
    let launched = false;
    const launch = async () => {
      launched = true;
      return 0;
    };
    assert.equal(
      await runWrapper(first, { root, launch, identityOf: async () => null, log: () => {} }),
      1,
    );
    assert.equal(
      await runWrapper(first, { root, launch, identityOf: async () => null, log: () => {} }),
      1,
    );
    assert.equal(launched, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("explicit bypass without allowBypass is refused before anything is written", async () => {
  const root = tmp();
  try {
    const r = await jenOpen(root, {
      config: { studio: { jen: { permissionMode: "bypass" } } },
      platform: "linux",
      env: ENV,
      resolve,
      spawnImpl: okSpawn([]),
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /allowBypass/);
    assert.equal(readState(root).state.generation, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
