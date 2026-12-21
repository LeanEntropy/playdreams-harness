# Real-GPU perf diagnostic (web, WebGL2, opt-in)

Load this before any FPS, frame-time, GPU-time or hitch claim about a browser game (three.js,
Phaser, Babylon): "does it hold 60 on Medium?", "did it get slower?", tier budgets, stutter hunts,
or numbers that look wrong (GPU time equal to the 16.7 ms frame interval, the same p95 on every
view, a headless or SwiftShader run, the wrong GPU on a hybrid laptop).

A perf number is evidence only if it names the GPU it came from, was measured in headed real
Chrome, and every attempt, including the ones that crashed, is on the record. This kit is a
diagnostic you run on purpose. `web-smoke` and `web-capture` stay headless and light: they print
their adapter and never report a software-rendered fps as perf.

WebGPU is out of scope (different adapter and timing APIs): a WebGPU game gets "timing
unavailable", never a guess.

## Setup (once per prototype)

1. Playwright is resolved from the prototype (`npm i -D @playwright/test` there). The scripts run
   from the harness; nothing is copied into the game.
2. Copy the examples from `.playdreams/engines/web/agent-extensions/realgpu-perf/` into the
   prototype (e.g. `prototypes/<id>/perf/`) and replace every value: `tiers.example.json` ->
   `tiers.json` (per tier: Chrome flags that select the adapter, the regex the game's own
   `UNMASKED_RENDERER` must match, budgets), `thresholds.example.json` -> `thresholds.json`,
   `perf-gate.config.minimal.json` (or the full example) -> `perf-gate.config.json`. Nothing about
   your hardware, budgets or views lives in the harness.
3. Config essentials: `url`; `views[]` (`id`, `setupExpr` run in the page to pose the view, e.g.
   through the contract's `applyShot` or probe hooks); `rendererExpr` (the game's own GL context,
   e.g. `window.__GAME_TEST__.renderer.getContext()`, else the largest WebGL canvas); `infoExpr`
   (three.js `renderer.info`, optional); `prewarmExpr` (e.g. `compileAsync`); **`driveExpr`** when
   test mode does not run its own rAF loop (otherwise you measure an idle page, rejected as
   `no-game-frames`); **`freezeDevServer: true`** when measuring a dev server others edit (an HMR
   reload mid-window fails the attempt). Gate numbers belong to a production build; a dev-server
   run is labelled `dev build`.
4. Point `outDir` at a gitignored `captures/` folder (the Gallery lists it under Screenshots only).

## Run

```bash
node .playdreams/scripts/realgpu-perf/measure.mjs --config <abs>/perf-gate.config.json --tier medium [--session s12] [--views a,b]
node .playdreams/scripts/realgpu-perf/gate.mjs    --config <abs>/perf-gate.config.json --tier medium --session s12   # re-evaluate later
node .playdreams/scripts/realgpu-perf/lock-status.mjs [--lock <path>]                                                # read-only lock diagnosis
```

Exit codes follow `verdict.mjs`: 0 PASS, 1 FAIL, 2 PENDING (unverifiable), 3 INVALID (absent: the
adapter, lock or config aborted the run, or no attempt is valid). An orchestrator that already
holds the lock passes `--lock-external` (the child verifies the lock is held by its parent pid).

In order: GPU lock (machine-wide, bounded FIFO wait, never steals) -> device probe (AC power, CPU
and GPU load) -> fresh temp profile -> headed Chrome with the tier's flags and a fixed 1920x1080
window -> **adapter read from the game's own context**; a mismatch, a software rasteriser or an
unverifiable throwaway-canvas reading stops the run -> per view a **COLD** window (first visit) and
a **WARM** window (after `warmupMs`), each >= 10 s and each written to `attempts.jsonl` **before**
it starts -> `gate.json` -> close only what it launched, delete the profile, release the lock.

Per window: rAF p50/p95/p99 and frames over 50 ms; **presented-frame** timing from a CDP trace
(separate from rAF; "unavailable" with reasons, never back-filled); GPU time from
`EXT_disjoint_timer_query_webgl2` around the game's own frame callbacks, resolved strictly FIFO,
with coverage and disjoint counts; empty **control queries** every 8th frame; game CPU per frame;
draws and triangles; a **hitch log** for every frame over `hitchMs` with shader compile, texture
and buffer upload deltas, long tasks and a likely cause.

## Before you say anything

- [ ] Name the GPU (`adapter` in each result) and the window mode. No GPU name, no claim.
- [ ] PASS only when every attempt completed, every view has cold and warm, all budgets hold and
      the device was idle on AC. **The worst attempt decides**; a rerun never erases a stall.
- [ ] PENDING is not PASS: busy GPU/CPU, battery, incomplete or failed attempts, a budgeted
      metric with no data.
- [ ] Cold and warm are different questions. Cold hitches (shader compiles, uploads) are fixed by
      prewarming, not by lowering steady-state cost.
- [ ] Quote rAF and presented timing separately. Frame p95 pinned at the refresh interval on every
      view is the **vsync cap, not headroom**: judge headroom by GPU p95 and game CPU p95.
- [ ] A `VSYNC TRAP` note (GPU p95 on the frame interval) is a **clue, not proof**: read the
      control queries (several ms with no draws = the timer counts waits) and rerun the view
      lighter. Do not optimise against it until confirmed.

## Pitfalls (each one cost a project real time)

- **Wrong adapter.** On a hybrid laptop Chrome's default is the integrated GPU; numbers from it
  say nothing about the target tier. Fix: tier flags (`--force_high_performance_gpu`) plus the OS
  per-app GPU setting; the adapter assert catches it.
- **Headless, SwiftShader, `--disable-gpu`, `--disable-frame-rate-limit`, `--disable-gpu-vsync`:**
  refused before launch.
- **GPU time equal to the vsync interval.** Sessions were spent chasing a 16.8 ms GPU p95 that
  matched the frame interval and was most likely a timing artifact; hence the trap is a clue.
- **Hitches measured as steady state.** A 400–600 ms stall turned out to be ~216 ms in
  `getProgramInfoLog` from shader variants first seen in play; prewarm (`compileAsync` with every
  variant present) before measuring.
- **A lock held for hours.** A hung run held the lock for 4 h. The lock has a heartbeat and a
  bounded wait; a stale lock with a **dead** holder is removed, a **live** holder is only
  diagnosed (`lock-status.mjs`). Never kill another agent's process, never by name.
- **Window mode.** Fixed 1920x1080 by default (labelled in every result); fullscreen equality is
  unproven.

Templates: `.playdreams/engines/web/agent-extensions/realgpu-perf/` (examples only). Kit:
`.playdreams/scripts/realgpu-perf/` (`lib/` tests run anywhere, no GPU needed).
