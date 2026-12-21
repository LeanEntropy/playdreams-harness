// The key-file lock (lib/pd-key-lock.mjs) and the races it closes: exclusive across async contexts
// and processes, re-entrant within one, stale locks broken; a device install between the trial's
// check and its replace; CLI and Studio signing in at once. Fake transports only; no network.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { candidatePath, claimCandidate, readSilent } from "./pd-key-candidates.mjs";
import { generatePdKey, readKeyFile, withKeyFileLock, writeKeyFile } from "./pd-key-file.mjs";
import {
  isStale,
  _lockInternals as L,
  lockPathFor,
  RECLAIM_STALE_MS,
  STALE_MS,
} from "./pd-key-lock.mjs";
import { saveKey } from "./pd-key-login.mjs";
import { signInStep } from "./pd-key-signin.mjs";
import { ensureTrial } from "./pd-key-trial.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const fresh = () => join(makeTempDir("pdkey-lock-"), "auth", "pd-key.json");
const run = () => ({ status: 0, stdout: "", stderr: "" }); // no icacls spawns
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const gate = () => {
  let open;
  const p = new Promise((r) => {
    open = r;
  });
  return { p, open };
};

test("one holder at a time across async contexts; re-entrant inside one; released after", async () => {
  const f = fresh();
  const order = [];
  const g = gate();
  const a = withKeyFileLock(f, async () => {
    order.push("a-in");
    await withKeyFileLock(f, () => order.push("a-nested")); // re-entrant: no deadlock
    await g.p;
    order.push("a-out");
  });
  await pause(30);
  const b = withKeyFileLock(f, () => order.push("b"));
  await pause(80);
  assert.deepEqual(order, ["a-in", "a-nested"], "b waits while a holds the lock");
  g.open();
  await Promise.all([a, b]);
  assert.deepEqual(order, ["a-in", "a-nested", "a-out", "b"]);
  assert.equal(existsSync(lockPathFor(f)), false, "released");
  await assert.rejects(
    withKeyFileLock(f, () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(existsSync(lockPathFor(f)), false, "released after a throw too");
});

test("another process's lock is honoured until it is released", async () => {
  const f = fresh();
  const marker = `${f}.released`;
  const lib = pathToFileURL(join(import.meta.dirname, "pd-key-lock.mjs")).href;
  const code = `const { withKeyFileLock } = await import(${JSON.stringify(lib)});
const { writeFileSync } = await import("node:fs");
await withKeyFileLock(process.argv[1], async () => {
  process.stdout.write("held\\n");
  await new Promise((r) => setTimeout(r, 400));
  writeFileSync(process.argv[2], "x");
});`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code, f, marker], {
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  await new Promise((r) => child.stdout.on("data", (d) => String(d).includes("held") && r()));
  const sawRelease = await withKeyFileLock(f, () => existsSync(marker));
  assert.equal(sawRelease, true, "the parent ran only after the child released");
  await new Promise((r) => (child.exitCode === null ? child.on("exit", r) : r()));
});

test("stale locks: a dead pid is broken at once, a live one is waited for, junk after 30 s", async () => {
  const now = Date.now();
  const host = "h";
  const dead = JSON.stringify({ pid: 1, host, at: now, nonce: "n" });
  assert.equal(isStale(dead, now, { now, host, alive: () => false }), true);
  assert.equal(isStale(dead, now, { now, host, alive: () => true }), false);
  assert.equal(
    isStale(dead, now, { now: now + 301000, host, alive: () => true }),
    true,
    "reused pid",
  );
  assert.equal(isStale("", now, { now: now + STALE_MS - 1, host }), false);
  assert.equal(isStale("", now, { now: now + STALE_MS + 1, host }), true);
  const other = JSON.stringify({ pid: process.pid, host: "elsewhere", at: now });
  assert.equal(isStale(other, now, { now: now + 1000, host }), false);

  const f = fresh();
  await withKeyFileLock(f, () => {}); // makes the directory
  const { hostname } = await import("node:os");
  const lock = lockPathFor(f);
  writeFileSync(lock, JSON.stringify({ pid: 2 ** 30, host: hostname(), at: Date.now() }));
  assert.equal(await withKeyFileLock(f, () => "got it"), "got it", "a dead owner's lock is broken");
  writeFileSync(lock, JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now() }));
  await assert.rejects(
    withKeyFileLock(f, () => {}, { timeoutMs: 150 }),
    { code: "PD_KEY_LOCKED" },
  );
  assert.ok(existsSync(lock), "a live owner's lock is left alone");
  writeFileSync(lock, "");
  const old = (Date.now() - STALE_MS - 5000) / 1000;
  utimesSync(lock, old, old);
  assert.equal(await withKeyFileLock(f, () => 1), 1, "an unreadable lock past 30 s is broken");
});

test("trial: a device install arriving between the check and the replace waits, then wins", async () => {
  const f = fresh();
  const device = generatePdKey();
  const go = gate();
  let installed = false;
  // A second sign-in, outside the trial's call (its own async context, like another process).
  const install = (async () => {
    await go.p;
    const k = { key: device, key_id: "dev1", kind: "device", login: "ada", method: "connect" };
    await withKeyFileLock(f, () => saveKey(f, k, {}, run));
    installed = true;
  })();
  const fetchFn = async () =>
    new Response(JSON.stringify({ expires_at: "2026-12-13T12:00:00.000Z" }), { status: 200 });
  const hooks = {
    beforeReplace: async () => {
      go.open(); // the install starts now, after the trial's check and before its replace
      await pause(100);
      assert.equal(installed, false, "the install is held off by the lock");
    },
  };
  const r = await ensureTrial({ keyFile: f, env: {}, fetchFn, run, hooks });
  assert.equal(r.created, true);
  await install;
  const file = readKeyFile(f);
  assert.deepEqual(
    [file.key, file.kind],
    [device, "device"],
    "the device key is never overwritten",
  );
});

test("CLI and Studio at once: the second waits for the first's candidate; each settles its own", async () => {
  const f = fresh();
  const cliGate = gate();
  const cli = signInStep({
    keyFile: f,
    env: {},
    run,
    noBrowser: true,
    detect: async () => ({ login: "ada" }),
    ssh: async (o) => {
      await cliGate.p;
      return { ok: true, key: o.newKey, key_id: "cli1", login: "ada", account: "ada" };
    },
  });
  await pause(50);
  const cliKey = readSilent(f).new_key;
  const studioSsh = [];
  const unknown = async () => new Response(JSON.stringify({ reason: "unknown" }), { status: 401 });
  const studio = await signInStep({
    keyFile: f,
    env: {},
    run,
    client: "studio",
    noBrowser: true,
    fetchFn: unknown,
    detect: async () => ({ login: "ada" }),
    ssh: async (o) => studioSsh.push(o),
  });
  assert.deepEqual([studio.ok, studio.recovering], [false, true], "Studio stops: not settled yet");
  assert.equal(studioSsh.length, 0, "and makes no candidate of its own");
  assert.equal(readSilent(f)?.new_key, cliKey, "nor touches the CLI's");
  // A record of another attempt appears meanwhile (Studio's, on a client without the claim check).
  const other = generatePdKey();
  writeKeyFile(candidatePath(f, other), { flow: "silent", method: "gh", new_key: other }, { run });
  cliGate.open();
  const done = await cli;
  assert.deepEqual([done.ok, readKeyFile(f).key], [true, cliKey]);
  assert.equal(readSilent(f)?.new_key, other, "the CLI settled only its own record");
  assert.equal(
    await claimCandidate(f, "ssh", generatePdKey(), run),
    false,
    "one unsettled at a time",
  );
});

// A lock left by a dead process on this host, at a fresh path. → the lock path.
async function deadLock() {
  const f = fresh();
  await withKeyFileLock(f, () => {}); // makes the directory
  const lock = lockPathFor(f);
  writeFileSync(
    lock,
    JSON.stringify({ pid: 2 ** 30, host: hostname(), at: Date.now(), nonce: "x" }),
  );
  return lock;
}
const nonceOf = (lock) => JSON.parse(readFileSync(lock, "utf8")).nonce;

test("stale reclaim: a replacement owner taking the lock mid-recovery keeps it", async () => {
  const lock = await deadLock();
  let a = null;
  // B has read the stale lock; before it reclaims, A breaks it and becomes the replacement owner.
  L.setHooks({
    afterStaleRead: () => {
      L.setHooks({});
      L.breakIfStale(lock);
      a = L.tryCreate(lock);
    },
  });
  try {
    L.breakIfStale(lock); // B
  } finally {
    L.setHooks({});
  }
  assert.ok(a, "A owns the lock");
  assert.equal(nonceOf(lock), a, "B's late reclaim left the replacement's lock alone");
  // A third waiter: neither its break nor its create gets past the live owner.
  L.breakIfStale(lock);
  assert.equal(L.tryCreate(lock), null, "C waits for A");
  assert.equal(nonceOf(lock), a);
  assert.equal(existsSync(L.reclaimPathFor(lock)), false, "the reclaim directory is gone");
  await L.release(lock, a);
  assert.equal(existsSync(lock), false);
});

test("stale reclaim: a third waiter during recovery cannot reclaim or create; one owner after", async () => {
  const lock = await deadLock();
  const during = [];
  L.setHooks({
    inReclaim: () => {
      L.breakIfStale(lock); // C: the reclaim directory is held, so it does nothing
      during.push(L.tryCreate(lock), existsSync(lock));
    },
  });
  try {
    L.breakIfStale(lock); // B
  } finally {
    L.setHooks({});
  }
  assert.deepEqual(during, [null, true], "the stale file still held the path; C got nothing");
  assert.equal(existsSync(lock), false, "B removed the stale lock it judged");
  const winner = L.tryCreate(lock);
  assert.ok(winner);
  assert.equal(L.tryCreate(lock), null, "exactly one owner");
  await L.release(lock, winner);
});

test("stale reclaim: a lock changed under the reclaim is kept; a release waits for the reclaim", async () => {
  const lock = await deadLock();
  let live = null;
  L.setHooks({
    inReclaim: () => {
      // The stale lock's owner was alive after all (a long hold) and rewrote nothing: simulate a
      // replacement landing between the first read and the reclaim by overwriting it in place.
      writeFileSync(
        lock,
        JSON.stringify({ pid: process.pid, host: hostname(), at: Date.now(), nonce: "live" }),
      );
      live = "live";
    },
  });
  try {
    L.breakIfStale(lock);
  } finally {
    L.setHooks({});
  }
  assert.equal(nonceOf(lock), live, "not byte-identical to the stale read: left alone");
  // A release while another process holds the reclaim directory waits for it to go.
  mkdirSync(L.reclaimPathFor(lock));
  const rel = L.release(lock, "live");
  await pause(30);
  assert.ok(existsSync(lock), "the release waits while the reclaim is held");
  L.setHooks({});
  (await import("node:fs")).rmdirSync(L.reclaimPathFor(lock));
  await rel;
  assert.equal(existsSync(lock), false, "then releases");
});

test("stale reclaim: a reclaim directory left by a dead process goes after its timeout", async () => {
  const lock = await deadLock();
  const dir = L.reclaimPathFor(lock);
  mkdirSync(dir);
  L.breakIfStale(lock);
  assert.ok(existsSync(lock), "a fresh reclaim directory is honoured");
  const old = (Date.now() - RECLAIM_STALE_MS - 5000) / 1000;
  utimesSync(dir, old, old);
  L.breakIfStale(lock);
  assert.equal(existsSync(lock), false, "an abandoned one is replaced and the stale lock broken");
  assert.equal(existsSync(dir), false);
});
