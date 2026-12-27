// stop() during start-up: nothing the runtime opened may outlive it, or the server's process stays.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import net from "node:net";
import { test } from "node:test";
import { watchPaid } from "./studio-drain.mjs";
import { nodeFs } from "./studio-host.mjs";
import { createStudioRuntime } from "./studio-runtime.mjs";
import { makeProject, waitFor } from "./studio-testkit.mjs";

/** A worker that posts `first` once and counts as running until terminate(). */
function workers(first) {
  const all = [];
  const spawnWorker = () => {
    const w = Object.assign(new EventEmitter(), { running: true });
    w.terminate = async () => {
      w.running = false;
      w.emit("exit", 1);
    };
    all.push(w);
    if (first) setImmediate(() => w.emit("message", first));
    return w;
  };
  return { all, spawnWorker, running: () => all.filter((w) => w.running).length };
}

const within = (p, ms, what) => {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
};

test("a worker that failed to start is ended, not dropped", async () => {
  const w = workers({ type: "failed", code: "NOPE" });
  const r = createStudioRuntime({ root: makeProject(), spawnWorker: w.spawnWorker });
  await r.start();
  assert.equal(r.status().role, "standalone");
  assert.equal(r.status().error, "NOPE");
  await r.stop();
  assert.deepEqual([w.all.length, w.running()], [1, 0]);
});

test("stop while the lock is held but no worker runs yet: none is left running", async () => {
  const w = workers();
  let reading;
  const inRead = new Promise((r) => {
    reading = r;
  });
  let open;
  const gate = new Promise((r) => {
    open = r;
  });
  let first = true;
  const fs = {
    ...nodeFs,
    readFile: async (p) => {
      if (first) {
        first = false;
        reading();
        await gate;
      }
      return nodeFs.readFile(p);
    },
  };
  const r = createStudioRuntime({ root: makeProject(), spawnWorker: w.spawnWorker, fs });
  const started = r.start();
  await inRead;
  await r.stop();
  open();
  await within(started, 3000, "start() after stop()");
  assert.equal(w.running(), 0);
});

test("stop while the host has not answered the registration: the request is dropped", async () => {
  const socks = new Set();
  const silent = net.createServer((s) => {
    socks.add(s);
    s.on("error", () => {});
  });
  await new Promise((r) => silent.listen(0, "127.0.0.1", r));
  const w = workers({ type: "listening", port: silent.address().port });
  const r = createStudioRuntime({ root: makeProject(), spawnWorker: w.spawnWorker });
  try {
    const started = r.start();
    await waitFor(() => socks.size > 0, 5000, "the registration");
    await r.stop();
    await within(started, 3000, "start() after stop()");
    assert.equal(w.running(), 0);
  } finally {
    for (const s of socks) s.destroy();
    silent.close();
  }
});

test("the wait for paid work always ends: a silent worker, the longest wait, a dead worker", async () => {
  const worker = () => Object.assign(new EventEmitter(), { postMessage() {} });
  const drained = async (running, limits, during = () => {}) => {
    const w = worker();
    const paid = watchPaid(w, limits);
    w.emit("message", { type: "listening", port: 1 });
    w.emit("message", { type: "paid", running });
    const t0 = Date.now();
    const p = paid.drain();
    assert.equal(paid.draining(), true);
    during(w);
    await within(p, 3000, "the wait");
    assert.equal(paid.draining(), false);
    return Date.now() - t0;
  };
  const quick = await drained([], { quietMs: 50, maxMs: 60_000 });
  assert.ok(quick < 1000, "nothing paid: a worker that does not answer is not waited for");
  const long = await drained(["image"], { quietMs: 20, maxMs: 300 });
  assert.ok(long >= 290, "a paid call is waited for past the quiet limit, up to the longest wait");
  await drained(["image"], { quietMs: 60_000, maxMs: 60_000 }, (w) => w.emit("exit", 1));
  const idle = watchPaid(worker(), { quietMs: 60_000, maxMs: 60_000 });
  await within(idle.drain(), 1000, "a worker that never listened");
});
