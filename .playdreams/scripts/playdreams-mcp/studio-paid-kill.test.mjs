// The session that hosts the studio is killed (no goodbye at all) while another session's paid job
// runs. studio-paid-stop.test.mjs is the orderly close; the providers are fakes on loopback.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { unsettledPaidJobs } from "../sprite-studio-paid-report.mjs";
import {
  expireLease,
  fakeProvider,
  hostProcess,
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

/** `first` hosts in its own process, `second` is attached and asks for the paid job. */
async function sessions(t) {
  const { root, store } = paidProject();
  const first = await hostProcess(root);
  const second = session(root);
  await second.start();
  assert.equal(second.status().role, "attached");
  t.after(async () => {
    await first.kill();
    await second.stop();
  });
  return { root, store, first, second };
}

test("the host is killed while a video is polled: the next host finishes it, paid once", async (t) => {
  reset({ video: RUNNING });
  const { root, store, first, second } = await sessions(t);
  assert.equal((await pay(second, root, "video")).error, undefined);
  provider.pollMs = 60_000;
  const polls = provider.polls;
  await waitFor(() => provider.polls > polls, LONG, "a poll that stays open");
  await first.kill();
  Object.assign(provider, { pollMs: 0, video: READY });
  await hosted(second);
  expireLease(store, "video");
  await waitFor(() => state(store, "video") === "succeeded", LONG, "the finished video");
  assert.deepEqual([provider.paid, provider.downloads], [1, 1]);
  assert.deepEqual(ledger(store), ["reserved", "submitted", "charged"]);
});

for (const kind of ["image", "video"])
  test(`the host is killed while a paid ${kind} request is open: unknown, counted, never repeated`, async (t) => {
    reset({ slowMs: 60_000 });
    const { root, store, first, second } = await sessions(t);
    const call = pay(second, root, kind);
    const early = call.then((r) => assert.fail(`answered before the kill: ${JSON.stringify(r)}`));
    await Promise.race([waitFor(() => provider.paid === 1, LONG, "the paid request"), early]);
    early.catch(() => {});
    await first.kill();
    assert.equal((await call).error?.sent, true);
    await hosted(second);
    expireLease(store, kind);
    await waitFor(() => state(store, kind) === "submitted-without-job-id", LONG, "the verdict");
    assert.deepEqual([provider.paid, ledger(store)], [1, ["reserved", "submitted"]]);
    assert.equal(unsettledPaidJobs(store).jobs[0].kind, kind);
  });
