// One runner at a time per video: two hosts polling the same take record it once, a runner that
// lost its lease records nothing, and the provider's job number survives a busy lock.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deps,
  IDS,
  ISO,
  store,
  stubProvider,
  submitted,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { driveTakes } from "./sprite-studio-generate-run.mjs";
import { claimLease, patchJobRecord } from "./sprite-studio-jobs.mjs";
import { readEvents } from "./sprite-studio-ledger.mjs";
import { advanceTake, readTakeJob, takeLocator } from "./sprite-studio-take-run.mjs";

const done = () => ({
  state: "succeeded",
  billing: { status: "charged", usd: null },
  error: null,
  raw: {},
});
const T0 = Date.parse(ISO());
const own = (provider, over) => {
  const { owner: _o, ...d } = deps(provider, over); // the default owner, as every host runs it
  return d;
};
const charges = (root) => readEvents(root).filter((e) => e.kind === "charged").length;

test("two hosts advancing one take at once: one polls, downloads and imports, one charge", async () => {
  const root = store("ss-own-two-");
  let imports = 0;
  const provider = stubProvider({
    poll: async () => {
      await new Promise((r) => setTimeout(r, 30));
      return done();
    },
  });
  await submitted(root, provider);
  const d = own(provider, { importFn: async () => ({ n: ++imports }) });
  const both = await Promise.all([advanceTake(root, IDS, d), advanceTake(root, IDS, d)]);
  assert.deepEqual(both.map((r) => r.jobState ?? r.action).sort(), [
    "owned-elsewhere",
    "succeeded",
  ]);
  const { poll, fetchResult } = provider.calls;
  assert.deepEqual([poll.length, fetchResult.length, imports, charges(root)], [1, 1, 1, 1]);
});

test("a runner whose lease was taken over while it waited records nothing and keeps the new lease", async () => {
  for (const at of ["poll", "download"]) {
    const root = store(`ss-own-lost-${at}-`);
    let clock = T0;
    const steal = () => {
      clock = T0 + 61_000; // the first runner stood still past its lease
      claimLease(root, IDS.takeId, {
        owner: "host-2",
        ttlMs: 60_000,
        now: () => clock,
        locator: takeLocator(root, IDS),
      });
    };
    const provider = stubProvider({
      poll: () => {
        if (at === "poll") steal();
        return done();
      },
      fetchResult: (_id, dest) => {
        steal();
        writeFileSync(dest, "MP4");
        return { bytes: 3 };
      },
    });
    await submitted(root, provider);
    const out = await advanceTake(root, IDS, own(provider, { now: () => clock }));
    assert.equal(out.action, "owned-elsewhere", at);
    assert.equal(charges(root), 0, at);
    assert.equal(readTakeJob(root, IDS).lease?.owner, "host-2", at);
  }
});

test("a slow host that wakes after another one finished the video does not import it again", async () => {
  for (const at of ["poll", "download"]) {
    const root = store(`ss-own-late-wake-${at}-`);
    let clock = T0;
    const imports = [];
    const fast = stubProvider({ poll: done });
    // The slow host stands still here. The fast one takes the expired lease, finishes and frees it.
    const sleep = async () => {
      clock = T0 + 61_000;
      const d = { now: () => clock, importFn: async () => imports.push("fast") };
      assert.equal((await advanceTake(root, IDS, own(fast, d))).jobState, "succeeded", at);
      assert.equal(readTakeJob(root, IDS).lease, null);
    };
    const slow = stubProvider({
      poll: async () => {
        if (at === "poll") await sleep();
        return done();
      },
      fetchResult: async (_id, dest) => {
        await sleep();
        writeFileSync(dest, "MP4");
        return { bytes: 3 };
      },
    });
    await submitted(root, slow);
    const finished = () => readTakeJob(root, IDS);
    const d = own(slow, { now: () => clock, importFn: async () => imports.push("slow") });
    const out = await advanceTake(root, IDS, d);
    assert.deepEqual([imports, out.action], [["fast"], "owned-elsewhere"], at);
    assert.deepEqual([finished().jobState, charges(root)], ["succeeded", 1], at);
  }
});

test("a long import keeps its lease: it blocks the process, so nothing can renew it meanwhile", async () => {
  const root = store("ss-own-long-import-");
  let clock = T0;
  const imports = [];
  const provider = stubProvider({ poll: done });
  await submitted(root, provider);
  const other = own(provider, { now: () => clock, importFn: async () => imports.push("other") });
  const importFn = async () => {
    imports.push("first");
    clock = T0 + 5 * 60_000;
    assert.equal((await advanceTake(root, IDS, other)).action, "owned-elsewhere");
  };
  const out = await advanceTake(root, IDS, own(provider, { now: () => clock, importFn }));
  assert.deepEqual([out.jobState, imports], ["succeeded", ["first"]]);
  assert.equal(readTakeJob(root, IDS).lease, null, "free again at once");
});

test("a take picked up long after it was sent is polled, not given up", async () => {
  const root = store("ss-own-late-");
  const provider = stubProvider({ poll: done });
  await submitted(root, provider);
  const d = own(provider, { now: () => T0 + 5 * 60 * 60_000 });
  await driveTakes(root, [IDS], d, { sleepFn: async () => {}, record: () => {} });
  assert.equal(readTakeJob(root, IDS).jobState, "succeeded");
  assert.equal(charges(root), 1);
});

test("a job number that cannot be saved is kept in the audit file, never dropped", async () => {
  const root = store("ss-own-receipt-");
  const provider = stubProvider({
    submit: () => {
      // The record can no longer take a number: another host gave the take up meanwhile.
      patchJobRecord(
        root,
        IDS.takeId,
        { jobState: "submitted-without-job-id" },
        { locator: takeLocator(root, IDS) },
      );
      return { providerJobId: "prov-77" };
    },
  });
  const out = await submitted(root, provider);
  assert.equal(out.ok, false);
  assert.match(out.error, /prov-77/);
  const file = join(root, "jobs", "accept-receipts.jsonl");
  assert.ok(existsSync(file));
  const line = JSON.parse(readFileSync(file, "utf8").trim());
  assert.deepEqual([line.requestId, line.takeId, line.actionId], ["prov-77", "t-001", "idle"]);
});
