---
name: web-smoke
description: Real-browser check for a web (Phaser/three.js) prototype, on request — fresh-build-and-preview (or dev-server) Playwright smoke via run-web-smoke.mjs; asserts console-clean + gameplay progression through window.__GAME_TEST__. Use when the user asks for it, or when you want proof a playable change actually runs. The Godot analog is `boot-smoke`, the Unity analog is `unity-playmode-smoke`.
---

# Web smoke — "test like a user"

`web-validate` proves the prototype **compiles and lints**. Neither that nor a screenshot proves it
**runs**. This is the runtime check: it drives a real browser against the prototype (via Playwright,
loaded from the *prototype's own* `node_modules` — the harness stays zero-dep) and asserts the game
actually boots, plays, and stays console-clean. Nothing runs it automatically and nothing gates on it.

## When to use

- When the user asks for it, or when you want proof a playable change actually runs.
- Before `web-capture`, if the prototype may not boot.
- Only when `config.json` engine is **web**. For Godot use `boot-smoke`, for Unity use
  `unity-playmode-smoke`.

## What a pass means

> A real browser ran the prototype with ZERO console errors and a proven gameplay-progression
> signal. A clean `web-validate` (type check + lint) only proves the code compiles, not that it runs.

## Preconditions

1. **Engine is web** (`.playdreams/config.json` → `engine: "web"`).
2. **`web-validate` already passed** for this prototype — don't smoke-test code that doesn't
   type-check/lint clean.
3. **An explicit prototype directory and, in a multi-prototype workspace, an explicit id.** Every
   invocation takes `--dir <abs>` (the prototype's app root); pass `--prototype <id>` too when the
   workspace registry needs to know which prototype the record belongs to. There is no implicit
   "current prototype."

## Run it

```bash
node .playdreams/scripts/run-web-smoke.mjs --dir <abs> [--prototype <id>] [--mode dev|dist] [--full] [--determinism] [--divergence <spec.json>]
```

This script is implemented by a separate workstream — the CLI contract below is what to rely on;
do not assume flags or output shape beyond what's documented here, and do not attempt to implement
or patch the script from this skill.

**CLI contract:**
- `--dir <abs>` — **required.** Absolute path to the prototype's Vite app root.
- `--prototype <id>` — optional prototype id (workspace registry key), threaded into the written record.
- `--mode dev|dist` — **default `dist`.** `dist` mode does a fresh `vite build` + `preview` of the
  built output — it proves the shippable build. `dev` mode targets the live Vite dev server instead
  (start/reuse/health-check via `web-dev-server.mjs`) — a faster inner-loop check while iterating.
- `--full` — also runs the prototype's own Playwright suite (`npm run test`), beyond the harness's
  own console/progression assertions.
- `--determinism` — adds a replay pass: the same seed and scripted input are driven on **two fresh
  pages** and the resulting state snapshots must match byte for byte. Also sweeps every number for
  non-finite values and, when the template declares `__GAME_TEST__.checkInvariants`, asserts its
  feel invariants. The verdict is folded into the run's overall `ok`.

- `--divergence <spec.json>` — the **input-decides-outcome** pass (a game, not a movie). From one
  seed, each on a fresh page: a **no-input control** (the outcome must not move), **take A** and
  **take B** (two different input scripts) and an optional **recover** script (miss, then success).
  Inputs go through normal controls only (Playwright keyboard and mouse); the outcome is read from
  the `renderGameToText()` snapshot. It passes only when the control holds, **both** takes reach
  their expected value, the two outcomes differ and every named side-effect count matches. No
  `__GAME_TEST__`, no spec, a bad spec or a missing outcome field → `UNVERIFIABLE`, never a pass. It
  writes `divergence.json` and one PNG per run under `.playdreams/var/screenshots/web/divergence-<ts>/`,
  with the first outcome difference (field, values, step) and a provenance sidecar
  (`input: scripted`, `inputFile: <spec>#takeA`). Write the spec from the brief's play-contract Proof line:

  ```json
  { "seed": 42, "outcome": "score", "stepMs": 100, "idle": { "ms": 2000 },
    "sideEffects": ["rewards", "lives"],
    "takes": [
      { "label": "walk to the gate", "script": [{ "key": "ArrowRight", "holdMs": 600 }],
        "expect": 1, "effects": { "rewards": { "eq": 1 } } },
      { "label": "jump early", "script": [{ "key": "Space" }, { "wait": 300 }], "expect": 0 } ],
    "recover": { "script": [{ "key": "Space" }, { "key": "ArrowRight", "holdMs": 600 }],
      "miss": { "afterStep": 0, "expect": 0 }, "expect": 1 } }
  ```

  The steps are `{key, holdMs?}`, `{click: [x, y], button?}` and `{wait: ms}`; any other step is
  refused, because a test API that writes game state proves nothing about play. `outcome` is a
  dotted path into the snapshot. An `expect` is a bare value (equals) or `{eq|ne|gt|gte|lt|lte|in}`.
  Effects are judged on the change from start to end.

**Why it catches what the other passes cannot.** The console/progression passes watch for errors and
forward motion; they are blind to a simulation that is merely *wrong*. An injected divide-by-zero
gave `desktop: PASS (frame 0 -> 119)` while `determinism: FAIL — entities[0].x = null (was 12)`.
That `null` is the point: `renderGameToText()` is JSON and **`JSON.stringify(NaN)` is `null`**, so a
naive finite-sweep sees a legal value. The pass diffs against an earlier snapshot and flags the
number→null transition.

A template that declares no invariants degrades honestly — `determinism: PASS` plus
`template declares no feel invariant` — rather than silently reporting full coverage.

**What it asserts:**
- **Console-clean** — no page/console errors during boot and through the exercised interaction.
- **Gameplay progression** — via `window.__GAME_TEST__`: calls `renderGameToText()`, drives time
  forward with `advanceTime(ms)`, and asserts the returned `frame` (and a progression signal) moved
  between samples — a static readout across advances is a failure, not a pass with a caveat.
- **The hook it drives** is defined once, in
  `.playdreams/engines/web/agent-extensions/_web-template-contract.md` (members, `testMode`,
  determinism, and the optional `checkInvariants`, `applyShot` and probe hooks). To write a
  gameplay test of your own against the same hook (`advanceTime` + `renderGameToText`, never
  wall-clock waits), see "Testing through `__GAME_TEST__`" in `_threejs-engineering.md`; the
  pattern is framework-agnostic and applies to Phaser prototypes too.
- **desktop + mobile** — both the desktop and mobile viewport/touch paths from the template's
  `tests/smoke.spec.ts` projects, per the template contract.
- **touch matrix (mobile targets only)** — when `scope-state.targets` includes `android`/`ios` (or
  `--touch` forces it), a real Playwright touchscreen tap on the canvas in a `hasTouch` context:
  console-clean through the tap, and — when the snapshot exposes a numeric `input.taps` counter —
  exactly ONE counted tap (2 = the touch + emulated-mouse double-fire class). Skipped with a note
  when no mobile target is declared; the Godot analog is `TouchInputHelper.gd` (`_gut-testing.md`).

**What it writes:** a smoke record into `.playdreams/var/state/feature-verify.json`
(`{smoke:{ok}, tests:{ok}, capture:{pngPath}}` plus `{prototypeId, framework, url, artifacts}`).
Nothing on the web track gates on it.

## Output

- **PASS** — zero console errors, gameplay progression proven, `dist`-mode build succeeded (when
  `--mode dist`). Safe to proceed to `web-capture` / review.
- **Adapter line** — every run prints `[web-smoke] adapter: <renderer>` (`[SOFTWARE]` for
  SwiftShader/llvmpipe and other software rasterisers). Under a software or unknown adapter the fps
  sample is **not reported as perf** and not written to the perf report: it measures the CPU
  rasteriser. Never quote a smoke fps as a performance result; perf claims need the real-GPU,
  opt-in perf diagnostic that names its adapter:
  `.playdreams/engines/web/agent-extensions/_realgpu-perf.md` (load it before any fps claim).
- **FAIL** — list console errors / the specific `__GAME_TEST__` assertion that failed, with
  whatever the script's own JSON output reports. Fix and re-run.
- **UNAVAILABLE** — Playwright not installed in the prototype's `node_modules`, or the dev
  server/build failed to start. Report as infrastructure, not a feature failure — the prototype's
  `npm install` (workspace root) is the usual fix.

## Gotchas

- **`dist` is the default and the shippable truth.** A prototype that only ever gets smoke-tested in
  `dev` mode can ship a build that fails to `vite build` cleanly.
- **Determinism is what makes this check non-flaky.** If a prototype leaks a raw `Math.random()` or
  `Date.now()` into gameplay code (a `coding-standards.md` violation), progression assertions become
  flaky across runs — a flaky `web-smoke` result is a strong signal to check for that first, not to
  retry in a loop.
- **Playwright loads from the prototype, not the harness.** If it's missing, that's a prototype
  dependency gap (`npm install` at the workspace root), not a harness install problem.
