# threejs-vite template

The 3D seed every PlayDreams **web-lane** prototype clones (the three.js sibling
of `phaser-vite`). A small, complete, juiced micro-game — steer a capsule around a
third-person arena, collect all the glowing orbs before the timer runs out, dodge
the roaming hazard (it drains your clock) — built on **three.js + Vite +
TypeScript (strict)**, wired for deterministic automated testing from the first
commit.

It is a real game skeleton, not a tech demo: keyboard **and** touch, procedural
geometry (zero binary assets), game feel (orb collect-pop, emissive pulse, camera
shake, a bright flash on the player), a follow camera, and a clean sim/render split you extend
rather than fight.

## Quick start

```bash
npm install
npm run dev        # http://127.0.0.1:5182
```

Play: **arrows / WASD** (desktop) or **drag anywhere** (touch) to move. Collect
all 6 orbs to win; the timer or repeated hazard hits end the round. **R** or a tap
restarts.

## Scaffold a new prototype from this template

```bash
cp -r engines/web/templates/threejs-vite  <your-workspace>/prototypes/<slug>
cd <your-workspace>/prototypes/<slug>
# rename "name" in package.json, then:
npm install
npm run dev
```

Then reshape the game: tune `src/config/tuning.ts`, rewrite the rules in
`src/game/sim.ts`, restyle `src/render/`. Keep the `window.__GAME_TEST__` contract
intact so the harness runners and your tests keep working.

## Scripts

| Script | Does |
|--------|------|
| `npm run dev` | Vite dev server with HMR (port 5182). |
| `npm run build` | Typecheck (`tsc --noEmit`) then `vite build` → `dist/`. |
| `npm run preview` | Serve the built `dist/` (port 4182). |
| `npm test` | Playwright smoke suite, desktop + mobile projects. |
| `npm run lint` | Biome check (lint + format + import order). |
| `npm run typecheck` | `tsc --noEmit`. |
| `npm run format` | Biome auto-fix. |

## The template contract

Every web template implements the same surface so the harness runners stay
framework-agnostic (Phaser and three.js drive through the identical hooks).

**`window.__GAME_TEST__`** (installed always, driven by tests):

- `renderGameToText(): string` — authoritative sim state as JSON:
  `{ frame, mode, score, target, timeLeft, seed, entities: [{type,x,z}] }`.
  `frame` and `score` are the progression signals. Positions are on the (x, z)
  ground plane; y (up) is a render concern only.
- `advanceTime(ms): void` — advance the fixed-timestep sim deterministically. In
  `testMode` this is the ONLY clock; RAF renders but never steps gameplay.
- `injectInput(action, opts?): void` — semantic input:
  `left | right | up | down | stop | tap`.
- `setSeed(seed): void` — reseed and restart.
- `getErrors(): string[]` — uncaught errors / rejections since load.

**URL params:** `?testMode=1` (fixed 60 Hz sim, seeded RNG, no real-time variance,
default seed 42), `?seed=N`.

**Determinism:** all gameplay randomness flows through the seeded RNG
(`src/core/rng.ts`); no `Math.random()` / `Date.now()` in gameplay code. Two loads
with the same seed + input sequence produce byte-identical `renderGameToText()`.

**Tuning:** every gameplay constant lives in `src/config/tuning.ts` (promotion
extracts it verbatim).

**Assets:** procedural geometry generated at boot (capsule, spheres, boxes,
icosahedron, a `GridHelper`) — the template runs with zero binary files. Static
files go under `public/assets/`.

**Input:** keyboard + pointer + touch (floating DOM virtual stick, safe-area-aware
DOM HUD). Works at desktop and 390×844.

## Impact effects

- `rig.shake("small" | "normal" | "big")` shakes the camera and fades out; sizes are in `TUNING.feel`.
- `arena.flashPlayer()` lights up the player once. Nothing flashes the whole screen, and the blinking
  after a hit stays at 3 a second.
- **Reduced motion** (`src/core/motion.ts`): follows the device setting until the player chooses. Key
  **M** switches it. Call `setReducedMotion(on)` from your settings menu. It stops the shake and the
  blinking, and halves the size changes.

## Architecture

```
src/
  main.ts              boot: error trap, env, game, test API (+ testMode warmup)
  styles.css           HUD / virtual-stick + safe-area insets
  config/tuning.ts     every gameplay constant (single source of truth)
  core/
    rng.ts             seeded mulberry32 RNG — all gameplay randomness
    clock.ts           fixed-timestep accumulator
    env.ts             URL params (testMode, seed)
    errors.ts          global error trap -> getErrors()
    testApi.ts         installs window.__GAME_TEST__
    motion.ts          the reduced-motion switch
    loop.ts            delta-clamped requestAnimationFrame loop
    renderer.ts        WebGLRenderer + resize-in-render (DPR-capped)
  game/
    types.ts           pure sim data shapes (no three.js)
    sim.ts             the whole game as pure, deterministic logic
    Game.ts            owns the sim, mirrors it onto the 3D view, plays juice
  systems/
    input.ts           keyboard + touch + injected -> one InputIntent
    virtualStick.ts    floating DOM touch stick
    cameraRig.ts       third-person follow camera + a shake that fades out
  render/
    theme.ts           colour tokens (scene ints + HUD CSS)
    dispose.ts         GPU-resource disposal (geometry/material/texture)
    scene.ts           builds the 3D scene, mirrors sim, orb/pulse juice
    hud.ts             DOM HUD: score / timer / banner (safe-area aware)
tests/
  smoke.spec.ts        Playwright: desktop-chromium + mobile-chromium
  feel.spec.ts         the effects: sizes, back to rest, reduced motion, no screen flash
```

The golden rule: **the sim is the source of truth; the 3D scene is a read-only
mirror of it.** Meshes, tweens, shake and flash never change sim state, so
gameplay stays deterministic and portable at promotion time. Sim space is a flat
`[0,width] x [0,depth]` ground plane; the view re-centres it on the world origin.

## three.js + Vite gotchas (baked into this template)

- **Headless screenshots need a compositor warmup (the big one).** A Playwright
  PAGE screenshot of a *cold* WebGL canvas comes back **blank** — headless
  Chromium does not include a freshly-created WebGL layer in a page-surface
  capture until it has been presenting frames for ~1 s (empirically: <500 ms →
  blank, ≥1000 ms → the real scene). The harness capture gate
  (`run-web-capture.mjs`) screenshots as soon as `window.__GAME_TEST__` appears,
  so this template **withholds the test API for `WARMUP_MS` (1500 ms) in testMode**
  (`src/main.ts`) to let the canvas warm the compositor first. Real play is never
  delayed. (Phaser dodges this by accident: its heavy boot naturally delays its
  own hook past the warmup.) This is NOT `preserveDrawingBuffer` — that flag does
  not fix it; only wall-clock warmup does.
- **Production builds minify fine.** Unlike Phaser 4 (which blanks when minified),
  three.js survives Vite 8's default Oxc minifier — verified via the dist-mode
  `web-smoke` gate. No `minify: false` workaround; `dist` ships minified (~545 kB,
  ~139 kB gzipped).
- **Cap the device-pixel-ratio.** `resizeRenderer` clamps DPR to `TUNING.render.maxDpr`
  (2) so a 3× phone never renders 9× the pixels and blows the fill-rate budget.
- **Dispose GPU resources on restart.** three.js does not GC geometries/materials/
  textures — `reseed()` rebuilds the arena through `render/dispose.ts` so rounds
  never leak VRAM.
- **WebGPU is deferred.** This template uses the stable `WebGLRenderer`, not
  `WebGPURenderer`/TSL (see `_threejs-engineering.md`).

## Provenance & licences

- Derived from the user's fork
  [`LeanEntropy/threejs-phaser-game-skills`](https://github.com/LeanEntropy/threejs-phaser-game-skills)
  (MIT) — the collect-the-pickups arena spirit, the delta-clamped loop
  (`core/loop.ts`), the DPR-capped renderer (`core/renderer.ts`), the disposal
  walk (`render/dispose.ts`), the pointer/virtual-stick model, and the
  canvas-inspection QA approach.
- Runtime/tooling: three.js (MIT), Vite (MIT), TypeScript (Apache-2.0),
  Playwright (Apache-2.0), Biome (MIT/Apache-2.0), pngjs (MIT).
