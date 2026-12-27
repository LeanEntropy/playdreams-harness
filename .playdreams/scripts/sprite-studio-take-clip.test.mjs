// A clip that is on disk but can't be opened here: the saved file is used again, the job ends only
// with the provider's storage time, and the user reads what is wrong. The network is a fake.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deps,
  IDS,
  ISO,
  PRICE,
  store,
  stubProvider,
  submitted,
} from "./lib/sprite-studio-take-fixtures.mjs";
import { jsonResponse, videoResponse, wanCtx } from "./lib/wan-net-fixtures.mjs";
import { billingView } from "./sprite-studio-generate.mjs";
import { readEvents, replayLedger } from "./sprite-studio-ledger.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { advanceTake, readTakeJob } from "./sprite-studio-take-run.mjs";
import * as wan from "./video-providers/wan.mjs";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const START = Date.parse(ISO());

/** A finished RunComfy job. `w.step()` is one question at `w.t`; `w.downloads` counts the clips. */
async function world(t, name) {
  t.mock.method(console, "error", () => {});
  const root = store(`ss-clip-${name}-`);
  await submitted(root, stubProvider());
  const w = { root, t: START + HOUR, downloads: 0, body: () => videoResponse() };
  w.probe = () => {
    throw new Error("moov atom not found");
  };
  const fetch = async (url) => {
    if (String(url).endsWith("/status")) return jsonResponse(200, { status: "completed" });
    if (String(url).endsWith("/result"))
      return jsonResponse(200, { output: { video: "https://storage.example/clip.mp4" } });
    w.downloads++;
    return w.body();
  };
  const ctx = wanCtx(fetch, { probe: (...a) => w.probe(...a) });
  const now = () => w.t;
  const iso = () => new Date(w.t).toISOString();
  w.step = () =>
    advanceTake(root, IDS, { ...deps(wan), ctx, now, iso, importFn: async () => ({ ok: true }) });
  w.job = () => readTakeJob(root, IDS);
  w.clip = join(paths(root).takeDir(...Object.values(IDS)), "clip.mp4");
  return w;
}

test("a clip that never opens: two downloads, and an end a day after the storage time", async (t) => {
  const w = await world(t, "never");
  for (; w.t < START + 30 * DAY; w.t += 6 * HOUR) await w.step();
  assert.equal(w.job().jobState, "downloading", "within the storage time it stays open");
  assert.equal(w.downloads, 2, "one more copy a day later was the same, so no third");
  const from = w.t;
  while (!/unknown/.test(w.job().jobState) && w.t < from + 5 * DAY) {
    await w.step();
    w.t += HOUR;
  }
  assert.equal(w.job().jobState, "provider-failed-unknown");
  assert.ok(w.t - from >= DAY && w.t - from <= 2 * DAY, `${(w.t - from) / HOUR} h`);
  assert.equal(w.downloads, 2);
  assert.ok(existsSync(w.clip), "the file stays for the user");
  assert.match(w.job().error, /saved as .*t-001\/clip\.mp4, but ffprobe could not open it/);
  assert.match(w.job().error, /stays counted in the limits\. Reconcile can still try/);
  assert.equal(replayLedger(readEvents(w.root)).totalAgainstCap, PRICE);
});

test("a missing ffprobe: the card names it, and the saved clip is used once it is there", async (t) => {
  const w = await world(t, "missing");
  w.probe = () => {
    throw Object.assign(new Error("spawn ffprobe ENOENT"), { code: "ENOENT" });
  };
  await w.step();
  const view = billingView(IDS.takeId, w.job());
  assert.match(view.problem, /ffprobe is not installed/);
  w.t += 6 * HOUR;
  w.probe = () => ({ durationSec: 5, width: 10, height: 20 });
  await w.step();
  const rec = w.job();
  assert.equal(rec.jobState, "succeeded");
  assert.equal(w.downloads, 1);
  assert.deepEqual([rec.clip.durationSec, rec.clip.width, rec.clip.height], [5, 10, 20]);
  assert.match(rec.clip.sha256, /^[0-9a-f]{64}$/);
});

test("a wrong file (a sign-in page) is replaced by a fresh copy a day later", async (t) => {
  const w = await world(t, "portal");
  w.body = () => new Response("<html>Sign in</html>", { status: 200 });
  await w.step();
  w.body = () => videoResponse();
  w.probe = () => ({});
  w.t += 25 * HOUR;
  await w.step();
  assert.equal(w.job().jobState, "succeeded");
  assert.equal(w.downloads, 2);
});

test("a saved file that was changed is not used", async (t) => {
  const w = await world(t, "changed");
  await w.step();
  writeFileSync(w.clip, "something else");
  w.probe = () => ({});
  w.t += HOUR;
  await w.step();
  assert.equal(w.downloads, 2);
  assert.equal(w.job().jobState, "succeeded");
});
