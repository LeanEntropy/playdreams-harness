// Closing the host of paid work: new work is refused before anything is reserved, what runs is
// waited for, and a batch releases the items it did not start.
import assert from "node:assert/strict";
import { test } from "node:test";
import { store as imageStore, OPTS, okCli } from "./lib/sprite-studio-image-fixtures.mjs";
import { deps, IDS, store, stubProvider, submitted } from "./lib/sprite-studio-take-fixtures.mjs";
import { costReport } from "./sprite-studio-budget.mjs";
import { driveTakes, isDriven } from "./sprite-studio-generate-run.mjs";
import { LEASE_TTL_MS } from "./sprite-studio-image-run.mjs";
import { generateImage } from "./sprite-studio-images.mjs";
import { createPaidWork, NOT_STARTED, PAID_WAIT_MS } from "./sprite-studio-paid-work.mjs";
import { readTakeJob } from "./sprite-studio-take-run.mjs";

const gate = () => {
  let open;
  const p = new Promise((r) => {
    open = r;
  });
  return { p, open };
};

test("close() waits for the running call, refuses a new one and reports every change", async () => {
  const seen = [];
  const paid = createPaidWork({ onChange: (r) => seen.push(r.length) });
  const g = gate();
  const call = paid.run("image", () => g.p.then(() => "done"));
  let closed = false;
  const close = paid.close().then(() => {
    closed = true;
  });
  await assert.rejects(
    paid.run("late", () => assert.fail("must not run")),
    { code: "STUDIO_CLOSING", status: 503 },
  );
  await new Promise((r) => setImmediate(r));
  assert.equal(closed, false);
  g.open();
  assert.equal(await call, "done");
  await close;
  assert.deepEqual(seen, [1, 0]);
});

test("a failed call ends the wait too, and with nothing running close() is immediate", async () => {
  const paid = createPaidWork();
  await assert.rejects(
    paid.run("x", () => Promise.reject(new Error("no"))),
    /no/,
  );
  await paid.close();
});

test("the longest wait is the image lease: a healthy call is never given up", () => {
  assert.equal(PAID_WAIT_MS, LEASE_TTL_MS);
});

test("an image batch finishes the running image and releases the ones it did not start", async () => {
  const root = imageStore("ss-paid-batch-");
  const paid = createPaidWork();
  let calls = 0;
  const cli = okCli();
  const runCli = async (o) => {
    calls++;
    paid.close();
    return cli(o);
  };
  const out = await paid.run("batch", () =>
    generateImage(root, { ...OPTS, count: 3, approved: true }, { runCli, paid }),
  );
  assert.equal(calls, 1);
  assert.deepEqual(
    out.results.map((r) => [r.ok, r.error === NOT_STARTED, r.billingStatus]),
    [
      [true, false, "charged"],
      [false, true, "not-charged"],
      [false, true, "not-charged"],
    ],
  );
  const kinds = costReport(root).events.map((e) => e.kind);
  assert.deepEqual(kinds, ["reserved", "submitted", "charged", "released", "released"]);
  assert.equal(costReport(root).unresolved.length, 0);
});

test("a closing host stops polling a video after the running step and leaves it to the next", async () => {
  const root = store("ss-paid-drive-");
  const provider = stubProvider();
  await submitted(root, provider);
  const paid = createPaidWork();
  const { owner: _o, ...d } = deps(provider);
  await driveTakes(root, [IDS], d, {
    paid,
    record: () => {},
    sleepFn: async () => {
      assert.equal(isDriven(root, IDS), true);
      paid.close();
    },
  });
  assert.equal(provider.calls.poll.length, 1);
  assert.equal(isDriven(root, IDS), false);
  const rec = readTakeJob(root, IDS);
  assert.deepEqual([rec.jobState, rec.providerJobId, rec.lease], ["running", "prov-9", null]);
});

test("a status poll is no paid work: closing waits for it only for a moment", async () => {
  const root = store("ss-paid-poll-");
  const g = gate();
  const provider = stubProvider({ poll: () => g.p });
  await submitted(root, provider);
  const seen = [];
  const paid = createPaidWork({ onChange: (r) => seen.push(r) });
  const { owner: _o, ...d } = deps(provider);
  const driving = driveTakes(root, [IDS], d, { paid, record: () => {} });
  await new Promise((r) => setImmediate(r));
  assert.equal(paid.polling, true);
  await paid.close();
  assert.deepEqual(seen, [], "nothing paid was reported");
  g.open({ state: "running", billing: { status: "unknown", usd: null } });
  await driving;
  assert.equal(paid.polling, false);
  assert.equal(readTakeJob(root, IDS).lease, null);
});
