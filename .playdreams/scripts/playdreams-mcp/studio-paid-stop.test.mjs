// Closing the session that hosts the studio while another session's paid job runs.
// Real runtimes, workers and generator processes; the providers are fakes on loopback.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { unsettledPaidJobs } from "../sprite-studio-paid-report.mjs";
import {
  expireLease,
  fakeProvider,
  ledger,
  paidProject,
  pay,
  record,
  session,
} from "./studio-paid-testkit.mjs";
import { waitFor } from "./studio-testkit.mjs";

const LONG = 30_000;
let provider;
before(async () => {
  provider = await fakeProvider();
});
after(() => provider.close());

const reset = (over) =>
  Object.assign(provider, { paid: 0, polls: 0, downloads: 0, slowMs: 0, pollMs: 0 }, over);
const RUNNING = { state: "running" };
const READY = { state: "succeeded" };
const hosted = (s) => waitFor(() => s.status().role === "host", LONG, "the takeover");
const state = (store, kind) => record(store, kind)?.jobState;

/** `first` hosts, `second` is attached and asks for the paid job. */
async function sessions(t, over) {
  const { root, store } = paidProject();
  const first = session(root, over);
  await first.start();
  const second = session(root);
  await second.start();
  assert.equal(second.status().role, "attached");
  t.after(async () => {
    await first.stop();
    await second.stop();
  });
  return { root, store, first, second };
}

test("closing while an image is generated: the call is answered and recorded first", async (t) => {
  reset({ slowMs: 1500 });
  const { root, store, first, second } = await sessions(t);
  const call = pay(second, root, "image");
  await waitFor(() => provider.paid === 1, LONG, "the paid request");
  const closing = first.stop();
  assert.equal(first.draining(), true);
  const late = await pay(second, root, "image");
  assert.equal(late.error?.code, "STUDIO_CLOSING", "no new paid work");
  const answer = await call;
  assert.equal(answer.error, undefined, answer.error?.message);
  await closing;
  assert.equal(state(store, "image"), "succeeded");
  assert.deepEqual([provider.paid, ledger(store)], [1, ["reserved", "submitted", "charged"]]);
});

test("closing while a video is sent: its job number is saved and the next host finishes it", async (t) => {
  reset({ slowMs: 1500, video: RUNNING });
  const { root, store, first, second } = await sessions(t);
  const call = pay(second, root, "video");
  await waitFor(() => provider.paid === 1, LONG, "the paid request");
  await first.stop();
  assert.equal((await call).error, undefined);
  assert.equal(record(store, "video").providerJobId, "prov-1");
  await hosted(second);
  provider.video = READY;
  await waitFor(() => state(store, "video") === "succeeded", LONG, "the finished video");
  assert.deepEqual([provider.paid, provider.downloads], [1, 1]);
  assert.deepEqual(ledger(store), ["reserved", "submitted", "charged"]);
});

test("closing while a video is polled: the next host finishes it; a failed one gives the money back", async (t) => {
  for (const [video, end, events] of [
    [READY, "succeeded", ["reserved", "submitted", "charged"]],
    [
      { state: "failed", billing: { status: "not-charged", usd: null } },
      "failed",
      ["reserved", "submitted", "released"],
    ],
  ]) {
    reset({ video: RUNNING });
    const { root, store, first, second } = await sessions(t);
    assert.equal((await pay(second, root, "video")).error, undefined);
    await waitFor(() => provider.polls > 0, LONG, "a poll");
    await first.stop();
    await hosted(second);
    provider.video = video;
    await waitFor(() => state(store, "video") === end, LONG, end);
    assert.deepEqual([provider.paid, ledger(store)], [1, events]);
  }
});

test("a job that outlasts the longest wait: the session ends, the job stays counted and listed", async (t) => {
  reset({ slowMs: 60_000 });
  const log = [];
  const over = { paidWait: { maxMs: 1500, log: { write: (l) => log.push(l) } } };
  const { root, store, first, second } = await sessions(t, over);
  const call = pay(second, root, "video");
  await waitFor(() => provider.paid === 1, LONG, "the paid request");
  const t0 = Date.now();
  await first.stop();
  const waited = Date.now() - t0;
  assert.ok(waited >= 1400 && waited < 10_000, `${waited} ms`);
  assert.match(log.join(""), /waiting for paid work.*video for goblin\/walk/);
  assert.match(log.join(""), /may have been charged.*never sent again/);
  assert.equal((await call).error?.sent, true, "the caller learns that it may have been paid");
  await hosted(second);
  expireLease(store, "video");
  await waitFor(() => state(store, "video") === "submitted-without-job-id", LONG, "the verdict");
  assert.deepEqual([provider.paid, ledger(store)], [1, ["reserved", "submitted"]]);
  const open = unsettledPaidJobs(store);
  assert.deepEqual([open.count, open.jobs[0].id], [1, "goblin/walk/t-001"]);
  assert.ok(open.usd > 0);
});

test("closing with only an unanswered poll open is quick, and another session can pay meanwhile", async (t) => {
  reset({ video: RUNNING });
  const { root, store, first, second } = await sessions(t);
  assert.equal((await pay(second, root, "video")).error, undefined);
  provider.pollMs = 600_000;
  const { polls } = provider;
  await waitFor(() => provider.polls > polls, LONG, "a poll that stays open");
  const t0 = Date.now();
  await first.stop();
  assert.ok(Date.now() - t0 < 3000, `closed after ${Date.now() - t0} ms`);
  await hosted(second);
  assert.equal((await pay(second, root, "image")).error, undefined);
  assert.equal(provider.paid, 2);
  assert.equal(record(store, "video").providerJobId, "prov-1");
});
