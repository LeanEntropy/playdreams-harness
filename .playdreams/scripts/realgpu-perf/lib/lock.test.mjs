// Lock fixtures: contention (FIFO), crash recovery, PID reuse / hung holder, bounded waits, lease ownership.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeTempDir } from "../../lib/test-tmp.mjs";
import {
  diagnoseLock,
  LockTimeoutError,
  readHolder,
  takeLock,
  verifyExternalLock,
} from "./lock.mjs";

const LOCK_LIB = pathToFileURL(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "./lock.mjs"),
).href;
const fast = {
  pollMs: 25,
  beatMs: 60,
  deadMs: 300,
  ticketMs: 5000,
  log: () => {},
  handleSignals: false,
};
const tmpLock = () => path.join(makeTempDir("pd-rgpg-lock-"), "gpu.lock");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("take and release removes the file and the ticket", async () => {
  const p = tmpLock();
  const l = await takeLock({ ...fast, lockPath: p, info: { task: "t1" } });
  const h = readHolder(p);
  assert.equal(h.pid, process.pid);
  assert.equal(h.leaseId, l.leaseId);
  assert.equal(h.task, "t1");
  l.release();
  assert.equal(fs.existsSync(p), false);
  assert.deepEqual(fs.readdirSync(`${p}.queue`), []);
});

test("contention is FIFO: waiters get the lock in arrival order", async () => {
  const p = tmpLock();
  const a = await takeLock({ ...fast, lockPath: p, info: { task: "a" } });
  const order = [];
  const b = takeLock({ ...fast, lockPath: p, info: { task: "b" } }).then((l) => {
    order.push("b");
    return l;
  });
  await sleep(40);
  const c = takeLock({ ...fast, lockPath: p, info: { task: "c" } }).then((l) => {
    order.push("c");
    return l;
  });
  await sleep(150);
  assert.deepEqual(order, [], "nobody takes a held lock");
  a.release();
  const lb = await b;
  await sleep(150);
  assert.deepEqual(order, ["b"], "c waits behind b");
  lb.release();
  (await c).release();
  assert.deepEqual(order, ["b", "c"]);
});

test("bounded wait: a live holder is never stolen; timeout carries a diagnosis", async () => {
  const p = tmpLock();
  const holder = await takeLock({ ...fast, lockPath: p, info: { task: "holder" } });
  await assert.rejects(takeLock({ ...fast, lockPath: p, maxWaitMs: 250 }), (e) => {
    assert.ok(e instanceof LockTimeoutError);
    assert.equal(e.diagnosis.state, "held");
    return true;
  });
  assert.equal(readHolder(p).leaseId, holder.leaseId, "holder untouched");
  holder.release();
});

test("crash: a holder killed without release leaves a stale file the next taker removes", async () => {
  const p = tmpLock();
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const {takeLock}=await import(${JSON.stringify(LOCK_LIB)});await takeLock({lockPath:${JSON.stringify(p)},pollMs:25,beatMs:60,handleSignals:false,log:()=>{}});console.log("held");setInterval(()=>{},1000)`,
    ],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true },
  );
  await new Promise((r) => child.stdout.once("data", r));
  assert.equal(readHolder(p).pid, child.pid);
  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));
  assert.equal(fs.existsSync(p), true, "crash left the lock file");
  const l = await takeLock({ ...fast, lockPath: p, maxWaitMs: 5000 });
  assert.equal(readHolder(p).pid, process.pid);
  l.release();
});

test("PID reuse / hung holder: alive pid with a stale heartbeat is diagnosed, never taken over or killed", async () => {
  const p = tmpLock();
  const other = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  try {
    fs.writeFileSync(
      p,
      JSON.stringify({
        protocol: 1,
        pid: other.pid,
        leaseId: "someone-else",
        task: "hung",
        startedAt: "2026-01-01T00:00:00Z",
      }),
    );
    const old = new Date(Date.now() - 3600_000);
    fs.utimesSync(p, old, old);
    const d = diagnoseLock(p, { deadMs: 300 });
    assert.equal(d.state, "stale-alive");
    assert.match(d.advice, /Do not kill/);
    await assert.rejects(takeLock({ ...fast, lockPath: p, maxWaitMs: 300 }), LockTimeoutError);
    assert.equal(readHolder(p).leaseId, "someone-else", "file untouched");
    assert.equal(other.exitCode, null, "the other process is still alive");
  } finally {
    other.kill();
  }
});

test("lease ownership: release never deletes a lock another lease now owns", async () => {
  const p = tmpLock();
  const l = await takeLock({ ...fast, lockPath: p });
  fs.writeFileSync(p, JSON.stringify({ protocol: 1, pid: process.pid, leaseId: "taken-over" }));
  assert.equal(l.check(), false);
  l.release();
  assert.equal(readHolder(p).leaseId, "taken-over");
});

test("waitOn: a foreign wait-only lock delays the take but is never created or removed", async () => {
  const p = tmpLock();
  const foreign = `${p}.foreign`;
  fs.writeFileSync(foreign, JSON.stringify({ pid: process.pid }));
  let got = false;
  const pr = takeLock({ ...fast, lockPath: p, waitOn: [foreign], maxWaitMs: 3000 }).then((l) => {
    got = true;
    return l;
  });
  await sleep(150);
  assert.equal(got, false);
  fs.unlinkSync(foreign);
  (await pr).release();
  assert.equal(got, true);
});

test("verifyExternalLock accepts only the named holder pid", async () => {
  const p = tmpLock();
  const l = await takeLock({ ...fast, lockPath: p });
  assert.equal(verifyExternalLock(p, process.pid).holder.pid, process.pid);
  assert.throws(() => verifyExternalLock(p, 999999), /held by pid/);
  l.release();
  assert.throws(() => verifyExternalLock(p, process.pid), /no lock file/);
});
