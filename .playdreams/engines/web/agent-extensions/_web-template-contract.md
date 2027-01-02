<!-- on-demand: the normative web-template contract. Read before writing/reviewing any web template
or prototype, and before implementing/using a web runner (web-dev-server, run-web-smoke,
run-web-capture). Source: web engine lane design (2026-07-03), harness source repo. -->
# The web template contract

Every web template MUST implement (this keeps the runners framework-agnostic):

- npm scripts: `dev`, `build` (tsc + vite build → `dist/`), `preview`, `test` (Playwright),
  `lint` (Biome), `typecheck` (tsc --noEmit).
- `window.__GAME_TEST__` (always installed, inert in prod). ONE sanctioned exception: in
  `testMode` a template MAY delay installing it for a short rendering warmup (threejs-vite: 1.5 s)
  so headless captures see a presented frame — the compositor-cold-start gotcha in
  `_threejs-engineering.md`. Runners wait for the hook, so the delay is transparent; never
  delay outside testMode. Members:
  - `renderGameToText(): string` — JSON `{ frame, mode, score, entities: [...] , ... }`;
    MUST include `frame` and a gameplay-progression signal.
  - `advanceTime(ms: number): void` — deterministically advance the fixed-timestep sim (testMode).
  - `injectInput(action: string, opts?: object): void` — semantic input
    (`left|right|up|down|primary|tap {x,y}` ...).
  - `setSeed(seed: number): void` — reseed the game RNG.
  - `getErrors(): string[]` — errors captured by the template's global error trap.
  - OPTIONAL `checkInvariants(): string[]` — the template's own FEEL invariant(s), as
    violation messages (`[]` = holds). It must have an EXTERNAL truth (derived from
    `tuning.ts`), never an author-chosen threshold. `run-web-smoke.mjs --determinism`
    reports "not declared" rather than failing when a template omits it.
  - OPTIONAL `applyShot(shot): void` — pose the view for a named shot from the
    prototype's `shots.json` (`run-web-capture.mjs --shot <id>`). A template without it
    can only serve **camera-independent** shots (viewport, DPR, sim time); the runner
    FAILS a camera shot rather than silently capturing the default framing.
  - OPTIONAL **probe hooks**, for checks that must put the game into a chosen state (reachable-view
    sampling, LOD-pop and shimmer diffs, feel and camera tests, perf diagnostics). Each one is
    optional and a runner or skill that needs a missing one reports "not declared" rather than
    failing, exactly like `checkInvariants`. They drive state only in `testMode` (or a dev build),
    and the camera stays `applyShot`'s job:
    - `setPose(pose): void` — place the player (and vehicle) from a pose record
      `{ position: [x,y,z], yaw?, camera?: {pos, look, fov}, ... }`; game-specific fields are allowed.
    - `samplePose(seed: number): pose` — return, without applying, a **reachable** pose for a
      seed, drawn from the game's own reachability (walkable areas, routes, navmesh). The returned
      record is the replay record: a seed alone does not replay a view once game state matters.
    - `setTime(hours: number | null): void` — force the time of day (0–24); `null` releases it back
      to the game clock.
    - `setLodProbe(probe | null): void` — override LOD/impostor selection (e.g. `{ freeze: true }`
      or `{ level: n }`) so two frames differ only in LOD; `null` restores normal selection.
- **HMR off on the harness's signal.** A template MUST disable Vite HMR when the
  environment variable `PLAYDREAMS_NO_HMR=1` is set (`server.hmr = false`), and MUST keep
  HMR on otherwise. The harness sets it while it owns the dev server for smoke or capture:
  a parallel agent saving a source file mid-run destroys the page's execution context, and
  that surfaces as a blank or wrong frame, not as a race. A human `npm run dev` never sets
  it, so interactive development is unaffected; `dist`/preview mode has no HMR at all.
- **Named shots.** A prototype MAY carry a `shots.json` (`{ version: 1, shots: [...] }`) —
  the comparison-grade framings for `run-web-capture.mjs --shot`. Each shot is
  `{id, camera?:{pos,look,fov}, viewport?, dpr?, simTimeMs?, input?:"frozen", apply?, doc?}`.
  The runner validates it strictly and fails closed on a malformed registry. A free-text
  `--label` capture stays available and is explicitly NOT comparison-grade.
- URL params: `?testMode=1` (fixed 60 Hz sim clock driven by `advanceTime`, RNG seeded, default
  seed 42, no real-time variance), `?seed=N`.
- Determinism: ALL gameplay randomness through the seeded RNG util; no `Date.now()`/`Math.random()`
  in gameplay code. This is EXECUTED, not just stated: `run-web-smoke.mjs --determinism` replays
  the same seed and the same scripted input burst on two FRESH pages and requires
  byte-identical `renderGameToText()`, plus a no-NaN sweep of the snapshot.
  `--divergence <spec.json>` checks that input decides the outcome. It plays a no-input control
  and two input scripts through the keyboard and mouse, and reads the outcome field from the
  snapshot. So `renderGameToText()` MUST expose the outcome the brief's Proof line names. The spec
  format is in the `web-smoke` skill.
- Input: keyboard + pointer + touch (virtual controls on touch devices, safe-area aware).
- Tuning: all gameplay constants in `src/config/tuning.ts` (single source; promotion extracts it).
- Assets: procedural placeholders generated at boot (runs with zero binary assets); static files
  under `public/assets/`.
- `tests/smoke.spec.ts` with projects `desktop-chromium` + `mobile-chromium` (touch, mobile
  viewport): console-clean, canvas non-blank, gameplay progression via `__GAME_TEST__`.
- **Agent output.** Screenshots, comparison sheets and iterations go under
  `.playdreams/var/screenshots/` (where `run-web-capture.mjs` already writes) or a gitignored
  folder (e.g. `prototypes/<p>/captures/`), never `public/`, `src/` or `assets/`. Only those three
  folders count as In Game in the Art Studio. Captures in `.playdreams/var/screenshots/`,
  `captures/` or `screenshots/` are listed under its **Screenshots** chip only; other untracked,
  unsourced files land in its **Agent output** chip instead of All (`_art-studio.md` §7a).

## Why this exists

The runners (`web-dev-server.mjs`, `run-web-smoke.mjs`, `run-web-capture.mjs`) and the overlay
skills (`web-validate`, `web-smoke`, `web-capture`) are written against this contract, not against
any one framework or template. A template that satisfies every clause above works with every
runner and gate in this engine lane — Phaser today, three.js in Phase 2, and any future template,
without runner changes. A template that violates the contract silently breaks the gates that
depend on it (a missing `__GAME_TEST__` hook fails the smoke gate's progression assertion; a
`Math.random()` in gameplay code breaks determinism the smoke gate relies on to be non-flaky).

## Scope

This is the single normative statement of the contract. `coding-standards.md` restates the
determinism/tuning/testing rules as day-to-day authoring guidance; if the two ever appear to
disagree, this file wins.
