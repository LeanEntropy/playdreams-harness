// studio-rewake, one waiter per Claude Code process (claudePid). Probe 2026-11-22, Claude Code
// 2.1.330 on Windows, headless stream-json session in a scratch project:
//   1. CLAUDE_PID is in every hook's env and is the same before and after /clear; the MCP server's
//      env has no CLAUDE_PID but its ppid IS that pid; CLAUDE_CODE_SESSION_ID changes on /clear.
//   2. A running async Stop hook survives /clear, and its exit 2 wakes the NEW session (it named the
//      old session id in its line: the bug this fixes). Waiters from older turns are not ended.
//   3. asyncRewake on SessionStart (matcher "clear|resume") wakes an idle session after /clear.
//   4. With a pre-clear Stop waiter alive, the SessionStart waiter and it both wait: two waiters
//      for one process, which the newest-wins lock below turns into one.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { INBOX_INDEX_REL } from "../scripts/lib/studio-inbox-context.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { poll, REWAKE_REL, shouldPoll } from "./studio-rewake.mjs";

const S1 = "11111111-aaaa-4bbb-8ccc-000000000001";
const S2 = "22222222-aaaa-4bbb-8ccc-000000000002";
const CP = process.pid; // the Claude Code process (alive: the waiter checks it every 10 s)
const ENTRY = { type: "command", command: 'node "x/.playdreams/hooks/studio-rewake.mjs"' };
const asyncEntry = { ...ENTRY, asyncRewake: true, timeout: 600 };

function put(root, rel, data) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof data === "string" ? data : JSON.stringify(data));
}
function project({ sessionStart = asyncEntry } = {}) {
  const root = makeTempDir("studio-rewake-proc-");
  put(root, ".claude/settings.json", {
    hooks: {
      Stop: [{ matcher: "", hooks: [asyncEntry] }],
      SessionStart: [{ matcher: "clear|resume", hooks: [sessionStart] }],
    },
  });
  put(root, ".playdreams/var/state/studio/host.json", {
    protocol: 2,
    nonce: "n1",
    pid: process.pid,
    port: 1,
  });
  put(root, INBOX_INDEX_REL, { claimable: [], boundSessions: [S1] });
  return root;
}
const rel = (name) => `${REWAKE_REL}/${name}`;
const read = (root, name) => readFileSync(join(root, rel(name)), "utf8");
/** A shared virtual clock whose sleep yields, so two pollers interleave. */
function clock() {
  const c = { t: 0 };
  c.now = () => c.t;
  c.sleep = async (ms) => {
    await new Promise((r) => setImmediate(r));
    c.t += ms;
  };
  return c;
}
const until = async (pred) => {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setImmediate(r));
};
const msg = (chatId, extra = {}) => ({ chatId, targetSession: S1, targetClaudePid: CP, ...extra });
const opts = (root) => ({ env: { CLAUDE_PROJECT_DIR: root }, claudePid: CP });

test("the /clear transition: the old waiter is superseded, one message wakes once, naming S2", async () => {
  const root = project();
  const c = clock();
  assert.ok(shouldPoll({ session_id: S1, hook_event_name: "Stop" }, opts(root)));
  const old = poll({
    root,
    session: S1,
    claudePid: CP,
    pid: 1001,
    now: c.now,
    sleep: c.sleep,
    capMs: 60_000,
  });
  await until(() => existsSync(join(root, rel(`claude-${CP}.pid`))));
  const t = shouldPoll(
    { session_id: S2, hook_event_name: "SessionStart", source: "clear" },
    opts(root),
  );
  assert.deepEqual(t, { root, session: S2, claudePid: CP });
  assert.equal(JSON.parse(read(root, `claude-${CP}.session.json`)).session, S2);
  const fresh = poll({
    ...t,
    pid: 1002,
    isAlive: () => true,
    now: c.now,
    sleep: c.sleep,
    capMs: 60_000,
  });
  assert.equal((await old).outcome, "superseded");
  put(root, INBOX_INDEX_REL, { claimable: [msg("c1")], boundSessions: [S1] });
  const r = await fresh;
  assert.deepEqual(r, { outcome: "woke", session: S2 });
  assert.deepEqual(JSON.parse(read(root, `claude-${CP}.woke.json`)), ["c1"]);
});

test("a lone pre-clear waiter wakes with the current session, not its own", async () => {
  const root = project();
  const c = clock();
  const sleep = async (ms) => {
    await c.sleep(ms);
    if (c.t === 2_000) {
      put(root, rel(`claude-${CP}.session.json`), { session: S2, at: "x" });
      put(root, INBOX_INDEX_REL, { claimable: [msg("c1")], boundSessions: [S1] });
    }
  };
  const r = await poll({
    root,
    session: S1,
    claudePid: CP,
    pid: 1001,
    isAlive: () => true,
    now: c.now,
    sleep,
  });
  assert.deepEqual(r, { outcome: "woke", session: S2 });
});

test("a chat id that woke the process under S1 never wakes it again under S2", async () => {
  const root = project();
  put(root, INBOX_INDEX_REL, { claimable: [msg("c1")], boundSessions: [S1] });
  const c = clock();
  const first = await poll({
    root,
    session: S1,
    claudePid: CP,
    pid: 1001,
    now: c.now,
    sleep: c.sleep,
  });
  assert.equal(first.outcome, "woke");
  put(root, rel(`claude-${CP}.session.json`), { session: S2, at: "x" });
  const again = await poll({
    root,
    session: S2,
    claudePid: CP,
    pid: 1002,
    now: c.now,
    sleep: c.sleep,
    capMs: 3_000,
  });
  assert.equal(again.outcome, "cap");
});

test("another process's message does not match; a stale session with this pid does", async () => {
  const root = project();
  put(root, INBOX_INDEX_REL, {
    claimable: [msg("c1", { targetSession: "other", targetClaudePid: 5 })],
    boundSessions: [S1, "other"],
  });
  const c = clock();
  const r = await poll({
    root,
    session: S2,
    claudePid: CP,
    pid: 1001,
    now: c.now,
    sleep: c.sleep,
    capMs: 3_000,
  });
  assert.equal(r.outcome, "cap");
});

test("SessionStart registered without asyncRewake records the session and never waits", () => {
  const root = project({ sessionStart: ENTRY });
  const p = { session_id: S2, hook_event_name: "SessionStart", source: "clear" };
  assert.equal(shouldPoll(p, opts(root)), null);
  assert.equal(JSON.parse(read(root, `claude-${CP}.session.json`)).session, S2);
  assert.ok(
    shouldPoll({ session_id: S2, hook_event_name: "Stop" }, opts(root)),
    "Stop still waits",
  );
});

test("an earlier version's plain-pid session lock is read and taken over", async () => {
  const root = project();
  put(root, rel(`${S1}.pid`), "4242");
  put(root, INBOX_INDEX_REL, { claimable: [msg("c1")], boundSessions: [S1] });
  const c = clock();
  const r = await poll({
    root,
    session: S1,
    claudePid: CP,
    pid: 1001,
    now: c.now,
    sleep: c.sleep,
    isAlive: () => true,
  });
  assert.equal(r.outcome, "woke");
  assert.equal(existsSync(join(root, rel(`${S1}.pid`))), false, "the legacy lock is gone");
  assert.equal(existsSync(join(root, rel(`claude-${CP}.pid`))), false, "own lock released");
});
