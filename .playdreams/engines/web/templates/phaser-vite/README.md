# phaser-vite template

The seed every PlayDreams **web-lane** prototype clones. A small, complete,
juiced micro-game — move a craft around an arena, grab all the relays before the
timer runs out, dodge the roaming hazard (it drains your clock) — built on
**Phaser 4 + Vite + TypeScript (strict)**, wired for deterministic automated
testing from the first commit.

It is a real game skeleton, not a tech demo: keyboard **and** touch, procedural
art (zero binary assets), game feel (hit freeze, shake, squash, sparks),
and a clean sim/render split you extend rather than fight.

## Quick start

```bash
npm install
npm run dev        # http://127.0.0.1:5180
```

Play: **arrows / WASD** (desktop) or **drag anywhere** (touch) to move. Collect
all 6 relays to win; the timer or repeated hazard hits end the round. **R** or a
tap restarts.

## Scaffold a new prototype from this template

```bash
cp -r engines/web/templates/phaser-vite  <your-workspace>/prototypes/<slug>
cd <your-workspace>/prototypes/<slug>
# rename "name" in package.json, then:
npm install
npm run dev
```

Then reshape the game: tune `src/config/tuning.ts`, rewrite the rules in
`src/game/sim.ts`, restyle `src/render/`. Keep the `window.__GAME_TEST__`
contract intact so the harness runners and your tests keep working.

## Scripts

| Script | Does |
|--------|------|
| `npm run dev` | Vite dev server with HMR (port 5180). |
| `npm run build` | Typecheck (`tsc --noEmit`) then `vite build` → `dist/`. |
| `npm run preview` | Serve the built `dist/` (port 4180). |
| `npm test` | Playwright smoke suite, desktop + mobile projects. |
| `npm run lint` | Biome check (lint + format + import order). |
| `npm run typecheck` | `tsc --noEmit`. |
| `npm run format` | Biome auto-fix. |

## The template contract

Every web template implements the same surface so the harness runners stay
framework-agnostic.

**`window.__GAME_TEST__`** (installed always, driven by tests):

- `renderGameToText(): string` — authoritative sim state as JSON:
  `{ frame, mode, score, target, timeLeft, seed, entities: [{type,x,y}] }`.
  `frame` and `score` are the progression signals.
- `advanceTime(ms): void` — advance the fixed-timestep sim deterministically.
  In `testMode` this is the ONLY clock; RAF stops stepping gameplay.
- `injectInput(action, opts?): void` — semantic input:
  `left | right | up | down | stop | tap`.
- `setSeed(seed): void` — reseed and restart.
- `getErrors(): string[]` — uncaught errors / rejections since load.

**URL params:** `?testMode=1` (fixed 60 Hz sim, seeded RNG, no real-time
variance, default seed 42), `?seed=N`.

**Determinism:** all gameplay randomness flows through the seeded RNG
(`src/core/rng.ts`); no `Math.random()` / `Date.now()` in gameplay code. Two
loads with the same seed + input sequence produce byte-identical
`renderGameToText()`.

**Tuning:** every gameplay constant lives in `src/config/tuning.ts` (promotion
extracts it verbatim).

**Assets:** procedural placeholder textures generated at boot — the template
runs with zero binary files. Static files go under `public/assets/`.

**Input:** keyboard + pointer + touch (floating virtual stick, safe-area-aware
HUD). Works at desktop and 390×844.

## Impact effects

`src/systems/feel.ts` does the hit freeze, a shake that fades out, squash with a spring back, and a
flash on the object that was hit. Sizes are in `TUNING.feel`.

- `feel.hit("small" | "normal" | "big", sprite, normal)`: one impact. Most should be small.
- `feel.update(deltaMs)`: once per frame. It returns the time that is not frozen; the scene gives that
  to the sim clock. The freeze delays steps and never changes one. In `testMode` nothing freezes.
- **Reduced motion** (`src/core/motion.ts`): follows the device setting until the player chooses. Key
  **M** switches it. Call `setReducedMotion(on)` from your settings menu.

Nothing flashes the whole screen, and one object flashes at most 3 times a second.

## Architecture

```
src/
  main.ts              boot: error trap, env, game, test API
  config/tuning.ts     every gameplay constant (single source of truth)
  core/
    rng.ts             seeded mulberry32 RNG — all gameplay randomness
    clock.ts           fixed-timestep accumulator
    env.ts             URL params (testMode, seed)
    errors.ts          global error trap -> getErrors()
    motion.ts          the reduced-motion switch
    spring.ts          a damped spring, for anything that swings back
    testApi.ts         installs window.__GAME_TEST__
  game/
    types.ts           pure sim data shapes (no Phaser)
    sim.ts             the whole game as pure, deterministic logic
    config.ts          Phaser GameConfig (FIT scaling, AUTO renderer)
  systems/
    feel.ts            hit freeze, shake, squash, flash (display only)
    input.ts           keyboard + touch + injected -> one InputIntent
    virtualStick.ts    floating touch stick
  render/
    theme.ts           colour tokens
    textures.ts        procedural placeholder textures
    hud.ts             score / timer / banner, safe-area aware
  scenes/
    BootScene.ts       generate textures, start Play
    PlayScene.ts       owns the sim, mirrors it onto sprites, plays juice
tests/
  smoke.spec.ts        Playwright: desktop-chromium + mobile-chromium
  feel.spec.ts         the effects: sizes, back to rest, reduced motion
```

The golden rule: **the sim is the source of truth; rendering is a read-only
mirror of it.** Sprites, tweens, particles and shake never change sim state, so
gameplay stays deterministic and portable at promotion time.

## Phaser 4 + Vite gotchas (baked into this template)

- **Production builds must NOT minify.** Phaser 4.2.0 renders a **silent blank
  canvas** (zero console errors) when its bundle is minified — both the Oxc
  minifier (Vite 8 / rolldown-vite default) and terser trigger it, and each of
  `mangle` and `compress` breaks it independently. Dev is unaffected, so it only
  shows up in `dist/` and the harness turn-end gate. `vite.config.ts` sets
  `build.minify: false`. The unminified bundle is ~1.2 MB gzipped; a prototype
  values "renders correctly" over bytes, and staging serves gzip/brotli.
- **Vite 8 is rolldown-vite (Oxc), not esbuild.** esbuild is not installed;
  `build.minify: "esbuild"` and the top-level `esbuild` config option are
  no-ops / errors. Use Oxc/terser knobs if you must minify.
- **Screenshot a WebGL canvas with `locator("#game-canvas").screenshot()`,**
  not a full-page `page.screenshot()`. Without `preserveDrawingBuffer`, a
  full-page shot reads the WebGL buffer after it is cleared and captures a blank
  frame. The element screenshot composites correctly (see `tests/smoke.spec.ts`).
- **`Phaser.Scene` already has an `input` field** (the InputPlugin). Don't name
  a scene property `input` — this template uses `controls`.

## Provenance & licences

- Derived from the user's fork
  [`LeanEntropy/threejs-phaser-game-skills`](https://github.com/LeanEntropy/threejs-phaser-game-skills)
  (MIT) — the collect-the-pickups arena spirit and the canvas-inspection QA
  approach. Upgraded from that fork's Phaser 3.80 pin to **Phaser 4**.
- Follows the official Phaser 4 agent skills (`phaserjs/phaser`, snapshot commit
  `539e718`) for v4 API truth.
- Runtime/tooling: Phaser (MIT), Vite (MIT), TypeScript (Apache-2.0),
  Playwright (Apache-2.0), Biome (MIT/Apache-2.0), pngjs (MIT).
