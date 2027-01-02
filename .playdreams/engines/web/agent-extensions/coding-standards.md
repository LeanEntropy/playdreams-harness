# Coding Standards — Web engine lane (Phaser 4 / TypeScript)

These standards apply to ALL game code you write in this lane. They restate the determinism/tuning
clauses of `_web-template-contract.md` as day-to-day rules — read that file first; it is the
normative source if the two ever disagree.

## Language & tooling

- **TypeScript, strict mode.** `tsconfig.json` keeps `"strict": true`. No `any` without a comment
  explaining why it's unavoidable (matches the harness-wide rule — this is not lane-specific).
- **Biome** for lint + format — not ESLint/Prettier. `npm run lint` runs Biome; don't add an
  ESLint/Prettier config alongside it.
- **Vite** is the build tool for every template: `dev` (HMR dev server), `build` (`tsc && vite
  build` → `dist/`), `preview` (serves `dist/`).
- **Max ~300 lines per file.** Split scenes/systems that grow past this into smaller files
  (`entities/`, `systems/`, `scenes/` — see the packaged scaffolds under
  `_phaser-engineering.md` for the layout).

## Determinism (mandatory, gate-enforced)

- **All gameplay randomness goes through the seeded RNG util** — never raw `Math.random()` or
  `Date.now()` in gameplay code. `?seed=N` and `__GAME_TEST__.setSeed()` must reseed the same RNG
  instance every code path reads from.
- **No wall-clock reads in gameplay logic.** In `?testMode=1`, `advanceTime(ms)` drives a fixed
  60 Hz sim clock — a stray `Date.now()`/`performance.now()` read in gameplay code breaks that
  determinism and makes the smoke gate flaky.
- Non-gameplay uses (a debug FPS counter, a log timestamp) are fine — the rule is about anything
  that affects simulated state.

## Tuning

All gameplay constants (speeds, spawn rates, damage, cooldowns, scoring) live in
`src/config/tuning.ts` — one file, single source of truth. Promotion (`/promote --to godot|unity`)
extracts this file verbatim into the rebuild pack. Don't scatter magic numbers through scene/entity
files; import from `tuning.ts`.

## `__GAME_TEST__` — mandatory, must stay wired

Every template installs `window.__GAME_TEST__` at boot (inert in production builds, always
present). It is the only contract the runtime gates (`web-smoke`) and Playwright specs drive
against — see `_web-template-contract.md` for the exact method signatures. When you add a new
entity/system/mode:
- extend `renderGameToText()`'s JSON so the new state is observable (frame + a progression signal
  are non-negotiable; add what a test needs to assert your feature worked);
- route new input through `injectInput()`'s semantic action set, not a raw DOM event dispatch;
- never let a refactor quietly drop or stub a `__GAME_TEST__` method — the smoke gate calls all of
  them and a missing method is a build-time contract violation, not a runtime one.

## Phaser idioms — no DOM game logic

- Prefer Phaser **Scenes** and **GameObjects** for all game state and rendering. Don't reach into
  the DOM for gameplay (a `<div>` HUD driven by gameplay state, raw `canvas` 2D context calls
  outside Phaser's renderer, etc.) — UI overlays that must be DOM (e.g. an accessibility layer) are
  the exception, not the default.
- Scene lifecycle (`init` → `preload` → `create` → `update`) owns setup/teardown; don't hold
  gameplay state in module-level globals that outlive a scene restart.

## Input — keyboard AND touch, both mandatory

Every template supports keyboard *and* pointer/touch input, not one or the other. Touch needs
virtual controls (on-screen buttons/stick) that are safe-area aware (don't render under a
notch/home-indicator). Desktop-only input is a contract violation the `desktop-chromium` +
`mobile-chromium` Playwright projects are built to catch.

## Dispose / cleanup discipline

On scene `shutdown`/`destroy`, remove everything the scene added that outlives it by default:
timers (`this.time.removeAllEvents()` or explicit handles), tweens, particle emitters, input
listeners, and any `EventEmitter` subscriptions to long-lived objects (a registry/event bus). A
scene that leaks a running tween or timer across a restart is the Phaser analog of the Godot
"disconnect manually from signals to long-lived objects" rule — same failure mode, same fix
(explicit teardown, not "it'll get garbage collected").

## Advisory: Phaser 3 deprecated APIs (v4 migration watch-list)

This lane targets Phaser 4 only — there is no v3 legacy to carry forward. But third-party examples,
AI training data, and copy-pasted snippets skew v3. `web-validate` runs an **advisory, warn-only**
grep for these patterns (never blocking — burn-in first, see `_phaser-engineering.md`). Full detail
and the complete migration checklist: `phaser-skills/v3-to-v4-migration/SKILL.md`.

| v3 pattern (flagged) | v4 replacement |
|---|---|
| `setPipeline('...')` / custom WebGL pipelines | `RenderNode`s; `sprite.setLighting(true)` for the old `Light2D` pipeline |
| `setTintFill()` | `setTint().setTintMode(Phaser.TintModes.FILL)` |
| `new Phaser.Display.Masks.BitmapMask(...)` | `sprite.filters.internal.addMask(...)` (the Filter system) |
| `Phaser.Geom.Point` | `Phaser.Math.Vector2` |
| `Math.PI2` | `Math.TAU` (note: `Math.TAU`'s value changed — it's now correctly `PI * 2`) |
| `Phaser.Struct.Set` / `Phaser.Struct.Map` | native `Set` / `Map` |
| Direct `gl.*` WebGL calls | an `Extern` game object (direct calls corrupt `WebGLGlobalWrapper` state) |
| `DynamicTexture`/`RenderTexture` draw calls without `.render()` | buffered — must call `.render()` to execute |
| Assuming `roundPixels` defaults `true` | v4 default is `false`; use `GameObject#vertexRoundMode` for per-object control |
| Shader game object built from positional args | `ShaderQuadConfig` object |

Cite `phaser-skills/v3-to-v4-migration/SKILL.md` (relative to `agent-extensions/`) when reporting an
advisory hit — don't just say "deprecated API," point at the section.
