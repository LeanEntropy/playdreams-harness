// Owner rule: Studio responsiveness outranks scanning, absolutely. A user request halts the art scan
// at once, even mid-file (that file's partial work is dropped and it is read again later); the scan
// resumes only once the host is idle; Stop scanning halts it until Rescan; the page's own quiet
// polling never counts as a user action.
import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { startBackgroundScan } from "./art-registry-background.mjs";
import { refreshArt } from "./art-registry-refresh.mjs";
import { createWorkerPass } from "./art-registry-scan-worker.mjs";
import { createScanGate, isBackgroundRequest } from "./art-scan-gate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const MB = 1024 * 1024;
function repo(files) {
  const root = makeTempDir("art-preempt-");
  const put = (rel, buf) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), buf);
  };
  put(".playdreams/config.json", Buffer.from('{"gameDir":"Game","gameDirMode":"subdir"}'));
  for (const [rel, buf] of Object.entries(files)) put(rel, buf);
  return root;
}
const live = (root) =>
  [...loadIndex(root).records.values()].filter((r) => !r.supersededBy).map((r) => r.file.path);
const clip = (n, mb) => Buffer.alloc(mb * MB, n);

test("a request arriving mid-file halts the scan inside that file; the file is read again later", () => {
  const root = repo({ "Game/art/a.mp4": clip(1, 4), "Game/art/b.mp4": clip(2, 4) });
  const gate = createScanGate();
  let chunks = 0;
  let leave = null;
  const fsLike = {
    ...nodeFs,
    readSync: (...a) => {
      chunks += 1;
      if (chunks === 2) leave = gate.enter(); // the user clicks while the 1st file is half read
      return nodeFs.readSync(...a);
    },
  };
  const r = refreshArt(root, { budgetMs: Infinity, fsLike, preempt: gate.preempt });
  assert.equal(r.preempted, true);
  assert.equal(r.complete, false);
  assert.equal(r.stalled, undefined, "a preempted pass is never a stall");
  assert.equal(chunks, 2, "it stopped at the next chunk, not at the end of the 4 MB file");
  assert.deepEqual(live(root), [], "the half-read file is not registered");
  // Still busy: the next pass does nothing at all, and is not judged a stall either.
  for (let i = 0; i < 3; i++) {
    const again = refreshArt(root, { budgetMs: Infinity, fsLike, preempt: gate.preempt });
    assert.equal(again.preempted, true);
    assert.equal(again.stalled, undefined);
  }
  leave();
  const done = refreshArt(root, { budgetMs: Infinity, fsLike, preempt: gate.preempt });
  assert.equal(done.complete, true);
  assert.deepEqual(live(root).sort(), ["Game/art/a.mp4", "Game/art/b.mp4"]);
});

test("a request mid-verify rewinds the cursor: the interrupted file is verified on the next pass", () => {
  const root = repo({ "Game/art/a.mp4": clip(1, 2), "Game/art/b.mp4": clip(2, 2) });
  assert.equal(refreshArt(root, { budgetMs: Infinity }).complete, true);
  writeFileSync(join(root, "Game/art/b.mp4"), clip(3, 3)); // changed in place: verify re-hashes it
  const gate = createScanGate();
  let leave = null;
  const fsLike = {
    ...nodeFs,
    readSync: (...a) => {
      if (!leave) leave = gate.enter();
      return nodeFs.readSync(...a);
    },
  };
  const r = refreshArt(root, { budgetMs: Infinity, fsLike, preempt: gate.preempt });
  assert.equal(r.preempted, true);
  leave();
  const sha = () => [...loadIndex(root).records.values()].filter((x) => !x.supersededBy).length;
  const before = sha();
  assert.equal(
    refreshArt(root, { budgetMs: Infinity, fsLike, preempt: gate.preempt }).complete,
    true,
  );
  const recs = [...loadIndex(root).records.values()].filter(
    (x) => x.file.path === "Game/art/b.mp4",
  );
  assert.ok(
    recs.some((x) => x.supersededBy),
    "the changed file got its new version after all",
  );
  assert.equal(sha(), before);
});

test("the background loop waits while a user is active, and Stop scanning holds it until Rescan", async () => {
  const root = repo({ "Game/art/a.png": clip(1, 1) });
  let t = 0;
  const gate = createScanGate({ now: () => t });
  const timers = [];
  const setTimer = (fn, ms) => {
    const h = { fn, ms };
    timers.push(h);
    return h;
  };
  const clearTimer = (h) => {
    const i = timers.indexOf(h);
    if (i >= 0) timers.splice(i, 1);
  };
  const fire = () => timers.shift()?.fn();
  let passes = 0;
  const refresh = (home, opts) => {
    passes += 1;
    return refreshArt(home, opts);
  };
  const leave = gate.enter();
  const bg = startBackgroundScan(root, {
    gate,
    idleMs: 750,
    setTimer,
    clearTimer,
    unref: false,
    refresh,
  });
  fire();
  assert.equal(passes, 0, "a request is in flight: no pass starts");
  leave();
  t = 500;
  fire();
  assert.equal(passes, 0, "idle for 500 ms only: still waiting");
  t = 800;
  bg.stopScan();
  fire();
  assert.equal(passes, 0, "stopped: no pass");
  assert.equal(timers.length, 0, "a stopped loop holds no timer");
  assert.equal(bg.state().stopped, true);
  bg.resumeScan(); // Rescan
  fire();
  assert.equal(passes, 1);
  assert.equal((await bg.done).complete, true);
  assert.deepEqual(live(root), ["Game/art/a.png"]);
});

test("in its worker thread the scan halts within a chunk of a request; the host thread never blocks", async () => {
  const root = repo({ "Game/art/big.mp4": clip(5, 64) });
  const gate = createScanGate();
  const pass = createWorkerPass(gate.shared);
  try {
    const run = pass.run(root, { budgetMs: Number.POSITIVE_INFINITY });
    // The host thread stays responsive while the worker hashes: a timer fires on time.
    const lag = await new Promise((res) => {
      const at = Date.now();
      setTimeout(() => res(Date.now() - at), 5);
    });
    assert.ok(lag < 200, `the request thread kept answering (${lag} ms)`);
    const leave = gate.enter();
    const at = Date.now();
    const state = await run;
    const ms = Date.now() - at;
    leave();
    if (state.complete) return; // a very fast disk finished before the request: nothing to halt
    assert.equal(state.preempted, true);
    assert.ok(ms < 1500, `halted promptly (${ms} ms)`);
    assert.deepEqual(live(root), []);
    assert.equal((await pass.run(root, { budgetMs: Number.POSITIVE_INFINITY })).complete, true);
    assert.deepEqual(live(root), ["Game/art/big.mp4"]);
  } finally {
    await pass.close();
  }
});

test("the page's own quiet traffic is not a user action", () => {
  assert.equal(isBackgroundRequest({ url: "/api/live", headers: {} }), true);
  assert.equal(
    isBackgroundRequest({
      url: "/api/art-studio/gallery/facets",
      headers: { "x-pd-background": "1" },
    }),
    true,
  );
  assert.equal(isBackgroundRequest({ url: "/api/art-studio/gallery/facets", headers: {} }), false);
  assert.equal(isBackgroundRequest({ url: "/art-studio/gallery", headers: {} }), false);
});

test("in a host, Gallery reads never scan; Stop scanning and Rescan drive the host scan", async () => {
  const { routeRescan, routeScanStop, scanForRead } = await import("./art-gallery-scan-routes.mjs");
  const { ART_RECORD_ACTIONS } = await import("./playdreams-mcp/actions-art-records.mjs");
  const calls = [];
  let stopped = false;
  const artScan = {
    state: () => ({
      complete: false,
      progress: { dirsDone: 1, dirsKnown: 2 },
      ...(stopped ? { stopped } : {}),
    }),
    stopScan: () => {
      calls.push("stop");
      stopped = true;
    },
    resumeScan: () => {
      calls.push("resume");
      stopped = false;
    },
  };
  const res = () => {
    const r = { status: 0, body: null };
    r.writeHead = (s) => {
      r.status = s;
    };
    r.setHeader = () => {};
    r.end = (b) => {
      r.body = b ? JSON.parse(b) : null;
    };
    return r;
  };
  assert.deepEqual(scanForRead({ artScan }, "/nowhere").progress, { dirsDone: 1, dirsKnown: 2 });
  assert.equal(scanForRead({ artScan }, "/nowhere").stoppable, true);
  const s = res();
  routeScanStop(s, { artScan });
  assert.equal(s.status, 200);
  assert.equal(s.body.scan.stopped, true);
  const r = res();
  routeRescan(r, makeTempDir("art-rescan-"), { artScan, limiter: { check: () => {} } });
  assert.equal(r.body.background, true);
  assert.deepEqual(calls, ["stop", "resume"]);
  const tool = ART_RECORD_ACTIONS.find((a) => a.name === "art_scan_stop");
  assert.equal(tool.handler({}, { studio: { artScan } }).stopped, true);
  assert.throws(() => tool.handler({}, { studio: {} }), /no background scan/);
  const none = res();
  routeScanStop(none, {});
  assert.equal(none.status, 409);
});

test("the page: a stopped scan says so, stops fast polling, and hides Stop scanning", async () => {
  const { pollStep, scanStatusText, showScanStop } = await import(
    "./sprite-studio-assets/gallery-versions.js"
  );
  assert.equal(showScanStop({ complete: false }), false, "no host scan: nothing to stop");
  const running = {
    complete: false,
    stoppable: true,
    progress: { dirsDone: 1, dirsKnown: 3, filesDone: 0, filesKnown: 0 },
  };
  assert.equal(showScanStop(running), true);
  assert.equal(pollStep(null, { scan: running }).wait, true);
  const stopped = { ...running, stopped: true };
  assert.equal(scanStatusText(stopped), "Scan stopped · Rescan resumes it");
  assert.equal(showScanStop(stopped), false);
  assert.equal(pollStep(null, { scan: stopped }).wait, false);
  assert.equal(showScanStop({ complete: true }), false);
  assert.equal(showScanStop(null), false);
});
