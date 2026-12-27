import assert from "node:assert/strict";
import { test } from "node:test";
import { enqueueReply, flushQueue, readQueue, removeQueued } from "./companion-reply-queue.mjs";

function fakeStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => {
      data.set(k, String(v));
    },
  };
}

test("readQueue: missing/corrupt storage -> []", () => {
  const s = fakeStorage();
  assert.deepEqual(readQueue(s), []);
  s.setItem("cd.replyQueue", "{not json");
  assert.deepEqual(readQueue(s), []);
});

test("enqueueReply appends {id, payload, queuedAt} and persists it", () => {
  const s = fakeStorage();
  const payload = { scope: "page:art-mood", ref: "art/v2.png", verdict: "approve", comment: "yes" };
  const q = enqueueReply(s, payload, () => "2026-07-07T00:00:00Z");
  assert.equal(q.length, 1);
  assert.equal(typeof q[0].id, "string");
  assert.ok(q[0].id.length > 0);
  assert.deepEqual(q[0], { id: q[0].id, payload, queuedAt: "2026-07-07T00:00:00Z" });
  assert.deepEqual(readQueue(s), q);
});

test("removeQueued drops one entry by id, keeping the rest in order", () => {
  const s = fakeStorage();
  const qa = enqueueReply(s, { ref: "a" }, () => "t1");
  enqueueReply(s, { ref: "b" }, () => "t2");
  const idA = qa[0].id;
  const q = removeQueued(s, idA);
  assert.equal(q.length, 1);
  assert.equal(q[0].payload.ref, "b");
});

test("flushQueue re-posts every entry; failures stay queued, successes are dropped", async () => {
  const s = fakeStorage();
  enqueueReply(s, { ref: "ok" }, () => "t1");
  enqueueReply(s, { ref: "still-down" }, () => "t2");
  const post = async (payload) => payload.ref === "ok";
  const r = await flushQueue(s, post);
  assert.equal(r.flushed, 1);
  assert.equal(r.remaining, 1);
  assert.equal(readQueue(s)[0].payload.ref, "still-down");
});

// A controllable async gate: lets a test hold a `post()` call open mid-await so it
// can interleave other operations (a concurrent enqueue, a second flush) before
// letting it resolve -- simulating real browser event-loop interleaving.
function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test("flushQueue: an entry enqueued during an in-flight flush is not lost", async () => {
  const s = fakeStorage();
  enqueueReply(s, { ref: "old" }, () => "t1");
  const gate = deferred();
  const post = async (payload) => {
    if (payload.ref === "old") await gate.promise; // hold the flush open mid-POST
    return true;
  };

  const flushPromise = flushQueue(s, post);
  // While the flush is still awaiting the "old" POST, the main thread enqueues a
  // new failed reply (this is the exact scenario that used to be lost: flushQueue's
  // pre-enqueue snapshot doesn't know "new" exists).
  enqueueReply(s, { ref: "new" }, () => "t2");
  gate.resolve();
  const r = await flushPromise;

  assert.equal(r.flushed, 1);
  // "new" must survive -- never silently dropped by flushQueue's blind overwrite.
  assert.deepEqual(
    readQueue(s).map((e) => e.payload.ref),
    ["new"],
  );
});

test("flushQueue: two overlapping flushes do not double-send the same entry", async () => {
  const s = fakeStorage();
  enqueueReply(s, { ref: "a" }, () => "t1");
  let postCount = 0;
  const gate = deferred();
  const post = async (_payload) => {
    postCount++;
    await gate.promise;
    return true;
  };

  // Simulates the `online` event firing twice on flapping wifi: a second flush
  // starts while the first is still awaiting its POST.
  const p1 = flushQueue(s, post);
  const p2 = flushQueue(s, post);
  gate.resolve();
  const [r1, r2] = await Promise.all([p1, p2]);

  assert.equal(postCount, 1); // the re-entrant call never re-POSTs
  assert.equal(r1.flushed, 1);
  assert.equal(r2.flushed, 0);
  assert.equal(r2.skipped, true);
  assert.equal(readQueue(s).length, 0);
});
