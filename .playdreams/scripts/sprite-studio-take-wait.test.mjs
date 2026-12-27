// A paid video with a job number survives any outage: trouble only makes the next question wait
// longer, the sweep goes on where a loop stopped, and only a "not found" that lasts, or the end of the
// provider's storage time, ends the job. Google's and RunComfy's adapters over a fake network.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { baseCtx, finished, jsonResponse } from "./lib/omni-net-fixtures.mjs";
import {
  deps,
  IDS,
  ISO,
  PRICE,
  store,
  stubProvider,
  submitted,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { videoResponse, wanCtx } from "./lib/wan-net-fixtures.mjs";
import { driveTakes, isDriven } from "./sprite-studio-generate-run.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { resumePaidJobs } from "./sprite-studio-paid-resume.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { reconcile } from "./sprite-studio-reconcile.mjs";
import { advanceTake, readTakeJob } from "./sprite-studio-take-run.mjs";
import { defaultBackoff } from "./sprite-studio-take-wait.mjs";
import * as omni from "./video-providers/omni.mjs";
import * as wan from "./video-providers/wan.mjs";
import * as dashscope from "./video-providers/wan-dashscope.mjs";

const START = Date.parse(ISO());
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const clipOf = (root) => join(paths(root).takeDir(...Object.values(IDS)), "clip.mp4");
const counted = (root) => replayLedger(readEvents(root)).totalAgainstCap;
const offline = async () => {
  throw new TypeError("fetch failed");
};
const jobOf = (root) => readTakeJob(root, IDS);

/** A submitted take, a clock that sleeping moves, and one studio sweep at that clock's time. */
async function world(t, name, adapter) {
  const root = store(`ss-wait-${name}-`);
  await submitted(root, stubProvider());
  const w = { root, t: START, fetch: offline, asked: [], rows: [] };
  const fetch = (url, init) => {
    w.asked.push(w.t);
    return w.fetch(url, init);
  };
  t.mock.method(Date, "now", () => w.t); // every module reads this clock
  const net = { fetch, probe: () => ({}) };
  w.ctx = adapter === omni ? baseCtx(net) : wanCtx(fetch, { probe: net.probe });
  w.drive = {
    sleepFn: async (ms) => {
      w.t += ms;
    },
    clock: () => w.t,
    record: (r) => w.rows.push(r),
  };
  const more = { now: () => w.t, backoffMs: defaultBackoff, maxProviderErrors: 5 };
  w.loop = () =>
    driveTakes(root, [IDS], { ...deps(adapter, more), ctx: w.ctx, iso: undefined }, w.drive);
  w.sweep = async () => {
    const studio = { provider: adapter, providerCtx: w.ctx, driveOpts: w.drive };
    const importFn = async () => ({ ok: true });
    const r = await resumePaidJobs(
      { root, cfg: {}, deps: { ...studio, importFn } },
      { now: () => w.t },
    );
    await r.driving;
    return r.resumed.length;
  };
  return w;
}

const omniDone = async () => jsonResponse(200, finished());
const wanDone = async (url) => {
  if (String(url).endsWith("/status")) return jsonResponse(200, { status: "completed" });
  if (String(url).endsWith("/result"))
    return jsonResponse(200, { output: { video: "https://storage.example/clip.mp4" } });
  return videoResponse();
};

for (const [name, adapter, done] of [
  ["omni", omni, omniDone],
  ["wan", wan, wanDone],
])
  test(`${name}: a dropped connection never ends a paid job; the next sweep saves its clip`, async (t) => {
    t.mock.method(console, "error", () => {});
    const w = await world(t, name, adapter);
    await w.loop();
    assert.equal(w.asked.length, 5);
    const gaps = w.asked.slice(1).map((at, i) => at - w.asked[i]);
    assert.deepEqual(gaps, [5000, 5000, 8000, 16000], "it waits as long as it wrote down");
    assert.equal(jobOf(w.root).jobState, "submitted");
    assert.equal(jobOf(w.root).pollError, "fetch failed");
    assert.equal(isDriven(w.root, IDS), false, "the loop ends and leaves the job to the sweep");
    assert.deepEqual(w.rows, [], "it is not counted as an ended run");

    w.t = START + 6 * 60 * MIN; // hours later, still offline
    assert.equal(await w.sweep(), 1);
    assert.equal(w.asked.length, 6, "one question, then a long wait");
    assert.equal(await w.sweep(), 0, "not before the written time");
    assert.equal(counted(w.root), PRICE);

    w.fetch = done;
    w.t = Date.parse(jobOf(w.root).nextPollAt);
    assert.equal(await w.sweep(), 1);
    assert.equal(jobOf(w.root).jobState, "succeeded");
    assert.ok(existsSync(clipOf(w.root)));
    assert.equal(await w.sweep(), 0);
  });

test("reconcile says 'succeeded' only once the clip is saved; until then the job stays open", async (t) => {
  t.mock.method(console, "error", () => {});
  const w = await world(t, "reconcile", omni);
  const opts = { provider: omni, ctx: w.ctx, importFn: async () => ({ ok: true }) };
  const uri = `${baseCtx().apiBase}/files/abc`;
  w.fetch = async (url) =>
    String(url).includes("/files/") ? offline() : jsonResponse(200, finished({ uri }));
  const first = await reconcile(w.root, opts);
  assert.equal(first.resolved.length, 0);
  assert.match(first.stillUnknown[0].reason, /not collected yet: fetch failed/);
  assert.equal(jobOf(w.root).jobState, "downloading");
  assert.equal(counted(w.root), PRICE, "nothing is booked without the clip");

  w.fetch = omniDone;
  const second = await reconcile(w.root, opts);
  assert.equal(second.resolved[0].jobState, "succeeded");
  assert.ok(existsSync(clipOf(w.root)));
});

test("a job that an older version gave up is collected too", async (t) => {
  const w = await world(t, "old", omni);
  const { finalizeJob } = await import("./sprite-studio-jobs.mjs");
  const { takeLocator } = await import("./sprite-studio-take-run.mjs");
  finalizeJob(w.root, IDS.takeId, {
    ...{ jobState: "timed-out-unknown", billing: { billingStatus: "unknown" } },
    ...{ now: ISO, locator: takeLocator(w.root, IDS) },
  });
  w.fetch = omniDone;
  assert.equal(await w.sweep(), 1);
  assert.equal(jobOf(w.root).jobState, "succeeded");
});

const HOUR = 60 * MIN;
const notFound = async () =>
  jsonResponse(404, { error: { code: "not_found", message: "no such job" } });
const forbidden = async (url) =>
  /storage/.test(String(url))
    ? new Response("<html>Sign in</html>", { status: 403 })
    : wanDone(url);
const unknownTask = async () => jsonResponse(200, { output: { task_status: "UNKNOWN" } });

for (const [name, adapter, answer, hours] of [
  ["omni", omni, notFound, 24],
  ["wan", wan, forbidden, 24],
  ["dashscope", dashscope, unknownTask, 12],
])
  test(`${name}: 'gone' ends a job only when it is said for ${hours} hours; the price stays counted`, async (t) => {
    t.mock.method(console, "error", () => {});
    const w = await world(t, `gone-${name}`, adapter);
    w.fetch = answer;
    w.t = START + 11 * MIN;
    const from = w.t;
    while (w.t < from + (hours - 1) * HOUR) {
      await w.sweep();
      w.t += 20 * MIN;
    }
    assert.notEqual(jobOf(w.root).jobState, "provider-failed-unknown", "a temporary answer");
    for (; w.t < from + (hours + 3) * HOUR; w.t += 20 * MIN) await w.sweep();
    const rec = jobOf(w.root);
    assert.equal(rec.jobState, "provider-failed-unknown");
    assert.match(rec.error, /stays counted in the limits\. Reconcile can still try: node /);
    assert.equal(counted(w.root), PRICE);
    w.t += DAY;
    assert.equal(await w.sweep(), 0, "never asked again by itself");
  });

test("one wrong clock reading neither ends a job nor puts off its next question", async (t) => {
  t.mock.method(console, "error", () => {});
  const w = await world(t, "clock", omni);
  for (const answer of [offline, notFound, async () => jsonResponse(200, { status: "queued" })]) {
    w.fetch = answer;
    w.t = START + 60 * DAY;
    await w.sweep();
    assert.notEqual(jobOf(w.root).jobState, "provider-failed-unknown");
    w.t = START + 3 * MIN;
    assert.equal(await w.sweep(), 1, "the time that was written with the wrong clock is ignored");
  }
  w.fetch = omniDone;
  w.t += 2 * MIN;
  await w.sweep();
  assert.equal(jobOf(w.root).jobState, "succeeded");
});

test("a 404 that is not the provider's own answer is only trouble", async (t) => {
  t.mock.method(console, "error", () => {});
  const w = await world(t, "proxy", wan);
  w.t = START + 60 * MIN;
  w.fetch = async () => new Response("<html>not here</html>", { status: 404 });
  for (let i = 0; i < 8; i++) {
    await w.sweep();
    w.t += 60 * MIN;
  }
  assert.equal(jobOf(w.root).jobState, "submitted");
});

test("nothing is asked for ever: a job ends a day after the provider's copy has expired", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const answer of [offline, async () => jsonResponse(200, { status: "in_progress" })]) {
    const w = await world(t, "life", omni);
    w.fetch = answer;
    w.t = START + 54 * DAY;
    await w.sweep();
    let asked = 0;
    for (
      w.t = START + 55 * DAY + MIN;
      asked < 100 && !/failed/.test(jobOf(w.root).jobState);
      asked++
    ) {
      await w.sweep();
      w.t += HOUR;
    }
    assert.ok(asked >= 24 && asked <= 26, `${asked} questions, an hour apart`);
    assert.match(jobOf(w.root).error, /older than 55 days/);
    assert.equal(counted(w.root), PRICE);
  }
});

test("a finished job is collected even after that time, if the provider still has it", async (t) => {
  const w = await world(t, "late", omni);
  w.t = START + 80 * DAY;
  w.fetch = omniDone;
  await w.sweep();
  assert.equal(jobOf(w.root).jobState, "succeeded");
});

test("a closing host stops a long wait at once", async (t) => {
  const w = await world(t, "closing", omni);
  const paid = { closing: false, poll: (step) => step() };
  let slept = 0;
  const sleepFn = async (ms) => {
    slept += ms;
    paid.closing = true;
  };
  const opts = { ...w.drive, paid, sleepFn, firstWaitMs: 60_000 };
  await driveTakes(w.root, [IDS], { ...deps(omni), ctx: w.ctx }, opts);
  assert.ok(slept <= 2000, `slept ${slept} ms`);
  assert.equal(w.asked.length, 0);
  assert.equal(isDriven(w.root, IDS), false);
});

test("a question that gets no answer at all is cut off", async (t) => {
  const w = await world(t, "hang", omni);
  let signal = null;
  w.fetch = async (_url, init) => {
    signal = init.signal;
    throw new TypeError("fetch failed");
  };
  await advanceTake(w.root, IDS, { ...deps(omni), ctx: w.ctx });
  assert.ok(signal instanceof AbortSignal);
});
