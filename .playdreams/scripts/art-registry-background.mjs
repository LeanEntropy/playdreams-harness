// The host's background art scan (plan 2026-11-20 R1). While a Studio host runs, one budgeted
// refresh pass (PASS_MS) runs every EVERY_MS until the scan reports `complete`, so a large tree
// finishes while nobody has the Gallery open. Each pass is the shared read-time refresh
// (art-registry-refresh.mjs): the same scan lock, the same resumable state, the same progress and
// stall facts the Gallery shows. The loop stops on `complete` or `stop()` (host exit) and then holds
// no timer. A pass never throws; a busy lock or an unwritable registry is a pass that moved nothing.
//
// With a `gate` (art-scan-gate.mjs) user requests outrank the scan: a pass starts only after the
// gate has been idle for `idleMs`, a request arriving mid-pass halts it (preempt, even mid-file) and
// the loop waits for idle again. `stopScan()` (the Stop scanning button) halts it until
// `resumeScan({ force })` (Rescan; force = a forced generation that trusts no cached hash). Each
// Rescan bumps a request generation; a pass carries force when it starts behind the newest request
// and acknowledges only the generation it was handed, once it returns without an error — a Rescan
// arriving mid-pass is never cleared by that older, unforced pass. A stopped loop holds no timer. `runPass` runs one pass elsewhere (the
// host: a worker thread, art-registry-scan-worker.mjs) and may return a promise. With `keepAliveMs`
// (the host) a completed scan resolves `done` and keeps passing at that interval, so files that
// appear later are found without a scan inside any user request.

import { refreshArt, scanState } from "./art-registry-refresh.mjs";
import { projectIdentity } from "./lib/art-project.mjs";

export const PASS_MS = 300;
export const EVERY_MS = 2000;
export const IDLE_POLL_MS = 250;

/**
 * startBackgroundScan(repoRoot, { everyMs, budgetMs, scanOpts, onPass, setTimer, clearTimer, unref,
 * gate, idleMs, runPass, keepAliveMs }) → { stop(), done, active(), state(), stopScan(), resumeScan() }. `done`
 * resolves with the completing pass's scan state, or null when stopped first.
 */
export function startBackgroundScan(
  repoRoot,
  {
    everyMs = EVERY_MS,
    budgetMs = PASS_MS,
    scanOpts = {},
    onPass = () => {},
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    unref = true,
    refresh = refreshArt,
    gate = null,
    idleMs = 750,
    runPass = null,
    keepAliveMs = 0,
  } = {},
) {
  const home = projectIdentity(repoRoot).home; // the Gallery scans the home, whichever checkout
  let timer = null;
  let running = true;
  let inPass = false;
  let last = null;
  let forceAsked = 0; // Rescan request generation (bumped by resumeScan({ force: true }))
  let forceDone = 0; // the newest generation a pass was handed and finished without an error
  let settle;
  const done = new Promise((resolve) => {
    settle = resolve;
  });
  const finish = (state) => {
    if (!running) return;
    running = false;
    if (timer != null) clearTimer(timer);
    timer = null;
    settle(state);
  };
  const schedule = (ms) => {
    if (timer != null) clearTimer(timer);
    timer = setTimer(pass, ms);
    if (unref) timer?.unref?.();
  };
  const preempt = gate ? gate.preempt : undefined;
  const one = (forced) => {
    const force = forced ? { force: true } : {};
    return runPass
      ? runPass(home, { budgetMs, ...force })
      : scanState(
          refresh(home, { ...scanOpts, budgetMs, ...force, ...(preempt ? { preempt } : {}) }),
        );
  };
  function after(state, handed) {
    inPass = false;
    last = state;
    // The forced generation is now in the scan cache; on an error the request stays and retries.
    if (!state?.error && handed > forceDone) forceDone = handed;
    try {
      onPass(state);
    } catch {}
    if (!running) return; // stopped from inside onPass
    const owed = forceAsked > forceDone; // a Rescan arrived after this pass started
    if (state.complete && !keepAliveMs && !owed) return finish(state);
    if (state.complete && keepAliveMs) settle(state); // the host keeps watching: new files later
    if (gate?.stopped()) return; // Stop scanning: no timer until resumeScan
    if (owed && !state.error) return schedule(state.preempted ? IDLE_POLL_MS : 0);
    if (state.complete) return schedule(keepAliveMs);
    schedule(state.preempted ? IDLE_POLL_MS : everyMs);
  }
  function pass() {
    timer = null;
    if (!running || inPass || gate?.stopped()) return;
    if (gate && gate.idleFor() < idleMs) return schedule(IDLE_POLL_MS); // a user is active: wait
    inPass = true;
    const gen = forceAsked; // the request this pass answers; a later one waits for the next pass
    const handed = gen > forceDone ? gen : 0;
    let out;
    try {
      out = one(handed > 0);
    } catch {
      out = { complete: false, error: "ERROR" };
    }
    if (typeof out?.then === "function")
      out.then(
        (st) => after(st, handed),
        () => after({ complete: false, error: "ERROR" }, handed),
      );
    else after(out, handed);
  }
  schedule(0);
  return {
    stop: () => finish(null),
    done,
    active: () => running,
    /** The last pass's scan state (null before the first), plus `stopped` while stopped. */
    state: () => {
      const s = last ?? { complete: false };
      return gate?.stopped() && !s.complete ? { ...s, stopped: true } : s;
    },
    stopScan: () => gate?.stop(),
    resumeScan: ({ force = false } = {}) => {
      if (force) forceAsked += 1;
      gate?.resume();
      if (running && !inPass) schedule(0);
    },
  };
}
