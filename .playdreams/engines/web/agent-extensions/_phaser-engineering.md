<!-- on-demand: Phaser 4 implementation workflow + engineering deep-dive. Read before writing gameplay
code in a Phaser prototype. The web analog of _godot-game-engineering.md. Paths below are relative
to agent-extensions/. -->
# Phaser 4 Game Engineering — usage notes

Distilled from the vendored official skills (`phaser-skills/` — API truth, pinned per `VERSION.md`)
and workflow/QA practice. This file is the workflow + the load-bearing gotchas; full API detail
lives in the vendored skill for each topic — follow the paths, don't re-derive from memory.

Tween easing curves: `../../../agent-extensions/_easing-functions.md` (engine-agnostic catalog +
Phaser `ease` string / CSS `cubic-bezier` mapping).

## Implementation workflow

1. Read `_web-template-contract.md` first — every scene you write must keep the contract's
   `__GAME_TEST__` hooks, determinism, and input rules intact.
2. Scaffold from the `phaser-vite` template (`engines/web/templates/`), never from scratch — see
   `CLAUDE.md`'s template-first rule (this lane's templates aren't Godot `.gd`/`.tscn`, but the same
   principle applies: don't hand-roll boilerplate a template already solved).
3. Structure: `scenes/` (Boot → Preload → Play → UI), `entities/`, `systems/`, `config/tuning.ts`,
   `assets/` (procedural generators), `tests/`. Keep each scene/system under ~300 lines.
4. Implement in playable increments: input → state → entities → collision/overlap → feedback →
   HUD/audio hook → diagnostics. Verify each increment in a live dev server before the next.
5. Before calling a feature done: run `web-validate` (typecheck + lint + advisory scan), then the
   `web-smoke` runtime gate, then `web-capture` for anything visible.

## Game & scene setup

- One `Phaser.Game` config: `type: Phaser.AUTO` (WebGL with Canvas fallback — don't force Canvas;
  it's deprecated in v4), explicit `width`/`height`, a `scene` array in boot order.
- Scene lifecycle: `init(data)` → `preload()` → `create()` → `update(time, delta)` →
  `shutdown`/`destroy`. `init`/`create` re-run on `scene.restart()` — don't assume one-time setup
  survives a restart; put truly one-time work in a separate Boot scene.
- Full detail + config reference + gotchas: `phaser-skills/game-setup-and-config/SKILL.md`,
  `phaser-skills/scenes/SKILL.md`.

## Scale, responsive layout, safe area

- Pick a `Phaser.Scale` mode deliberately: `FIT` (letterbox, preserve aspect — the usual default
  for a fixed-aspect prototype), `RESIZE` (canvas tracks the parent 1:1 — matches DOM UI overlays,
  costs more GPU fill-rate), `ENVELOP` (fill and crop).
- **Gotchas that bite every prototype:** the parent element needs explicit CSS dimensions (an
  unstyled `<div>` has zero height and breaks centering) — don't fight this with padding on the
  parent, use a wrapper; don't style the `<canvas>` directly, the ScaleManager owns its
  width/height/margins; fullscreen requests must fire on `pointerup`, not `pointerdown`, to work on
  touch devices.
- **Safe area:** touch virtual controls and any HUD near screen edges must respect
  `env(safe-area-inset-*)` on the canvas's parent — a notch/home-indicator device is not an edge
  case in the mobile QA gate, it's a required check. DOM UI from `emit-web.mjs` already sits in a
  `.pd-safe` box (full-bleed art excepted); the host page still needs `viewport-fit=cover`.
- Full detail: `phaser-skills/scale-and-responsive/SKILL.md`.

## Arcade physics (the default)

- Arcade Physics is the default choice for platformers, top-down, runners, and shooters — fast AABB,
  deterministic, cheap. Reach for Matter.js only when Arcade's AABB model is insufficient (rotation,
  slopes, joints, stacking, compound shapes) — that's a deliberate escalation, not a default.
- Enable per-scene via game config (`physics: { default: 'arcade', arcade: { gravity, debug: false }
  }`); `debug: false` is a **release requirement** (see the QA gate below), not just a default.
- `this.physics.add.collider(a, b)` / `.add.overlap(a, b)` register a persistent per-frame check —
  register once in `create()`, don't re-register every `update()`. Use `physics.add.group` /
  `staticGroup` for collections (enemies, platforms) rather than manual pairwise colliders.
- Full detail: `phaser-skills/physics-arcade/SKILL.md` (Matter escalation path:
  `phaser-skills/physics-matter/SKILL.md`).

## Input — keyboard, pointer, touch

- Keyboard: `this.input.keyboard.createCursorKeys()` for polling movement each `update()`; use
  `keydown-<KEY>` events for one-shot actions, or `Phaser.Input.Keyboard.JustDown(key)` when polling.
- Pointer/touch: `sprite.setInteractive()` + `pointerdown`/`pointerup`/`pointermove` on the object,
  or `this.input.on('pointerdown', ...)` scene-wide for taps anywhere. Multi-touch needs
  `input.addPointer(n)` beyond the default single extra pointer.
- Touch-specific correctness: handle `pointerup`, `pointerupoutside`, and `pointercancel` so a
  dragged-off virtual button doesn't get stuck "held" — this is the single most common mobile input
  bug. Route all touch input through the same semantic actions `__GAME_TEST__.injectInput()` uses,
  so a virtual button and a test-injected input hit identical code.
- Full detail: `phaser-skills/input-keyboard-mouse-touch/SKILL.md`.

## Asset loading + procedural placeholders

- Real assets: `this.load.image/spritesheet/atlas/audio(...)` in `preload()`; static files live
  under `public/assets/` per the template contract.
- **Procedural placeholders (contract requirement — the game must run with zero binary assets):**
  v4 removed the old `Create.GenerateTexture` palette system. The v4 way is `Graphics.
  generateTexture(key, width, height)` — draw shapes with `this.add.graphics()`, bake to a texture,
  `destroy()` the Graphics object, then use the key as a normal texture on a Sprite/Image. Cheap,
  one-time cost at boot; don't regenerate every frame (Graphics redraw is expensive — bake once).
  Full detail: `phaser-skills/graphics-and-shapes/SKILL.md`, `phaser-skills/loading-assets/SKILL.md`.

## Particles and tweens (juice)

- `this.add.particles(x, y, textureKey, config)` for continuous/burst emitters (impacts, trails,
  pickups); reuse an emitter instead of creating one per event when the event repeats often.
- **Impacts: `src/systems/feel.ts` of the starter** — hit freeze, a shake that fades out, squash and a
  flash on the object, with a reduced-motion switch. Sizes, order and flash limits:
  `../../../agent-extensions/_game-feel.md`. Not `cameras.main.flash()`: it lights the whole screen.
- `this.tweens.add({...})` for one-shot feel (pop-up text, UI pop-ins). Chain/stagger tweens for
  combo feedback rather than hand-rolled per-frame lerps.
- Both must be torn down on scene shutdown (see `coding-standards.md`'s dispose discipline) —
  a leaked emitter or looping tween across a restart is a common "why does this get slower after
  three restarts" bug.
- Full detail: `phaser-skills/particles/SKILL.md`, `phaser-skills/tweens/SKILL.md`.
- Looping menu/title/loading background or shape animation (`recipe: motion-loop-catalog`): redraw
  one `Graphics` from a 12 s loop clock in `update()`. Contract and 80 named loops:
  `../../../agent-extensions/_motion-loops.md`.

## Performance basics

- Profile before optimizing; Arcade physics + sprite batching cover most 2D prototype budgets
  without special-casing.
- Group `Graphics` objects together (each breaks the render batch); bake static shapes to textures
  via `generateTexture` rather than redrawing every frame.
- Cap device-pixel-ratio on `RESIZE` scale mode — a 1:1 canvas at native DPR on a high-res phone can
  blow the GPU fill-rate budget.
- Watch active tween/timer/particle counts as a cheap proxy for "did this leak" across restarts.

## The QA gate checklist

This is what `web-smoke` / `web-validate` / manual verification check before a feature counts as
done. Zero tolerance on the first three — they're pass/fail, not judgment calls:

- **Console-clean** — no console/page errors during boot, play, restart, and the input paths you
  exercised. `__GAME_TEST__.getErrors()` is the source of truth for the runtime gate.
- **Canvas non-blank** — pixel-sample the canvas; a black/solid-color frame is a failed capture,
  not a valid "nothing to render yet" state (see `web-capture`'s pixel gate).
- **Gameplay progression** — `renderGameToText()`'s `frame` and progression signal actually advance
  across `advanceTime()` calls; a static readout across ticks means the sim isn't running.
- **Desktop + mobile viewports** — both `desktop-chromium` and `mobile-chromium` Playwright projects
  pass; mobile is not optional even for a desktop-first prototype.
- **Touch targets** — on-screen controls are reachable, separated, and safe-area aware; no gameplay
  input lost to page scroll (`touch-action`/`preventDefault` on the canvas parent).
- **Audio unlock** — if the prototype has audio, verify the `this.sound.locked` → `'unlocked'` event
  flow (Phaser auto-unlocks on first touch/click/key; don't hand-roll this, but do verify a
  first-interaction SFX/music cue actually plays, not just that `play()` was called before unlock).
  Full detail: `phaser-skills/audio-and-sound/SKILL.md`.
- **Debug output gated off** — `physics.arcade.debug` / `world.drawDebug` false, no FPS/diagnostics
  overlay, no scene-skip or god-mode shortcut reachable in a release build.

## If no vendored skill covers it

`context7` MCP for framework docs beyond what's vendored → search the prototype for similar existing
code → build from first principles, then run `web-validate` (typecheck/lint still catch most
mistakes even without a topic-specific reference).

## Known Phaser 4 gotchas (discovered building `phaser-vite`, 2026-07-03)

- **Minification silently blanks the canvas.** Phaser 4.2.0 does not survive JS minification —
  Oxc (Vite 8 / rolldown-vite default) AND terser both break it; `mangle` and `compress` each break
  it independently; `keep_classnames`/`keep_fnames` do NOT help. Dev is unaffected, so this only
  bites `dist/` — exactly the failure class the dist-mode `web-smoke` gate catches. Templates ship
  `build.minify: false`; do not "optimize" it back on. (~1.2 MB gzip unminified is fine for
  prototypes; hosting serves gzip/brotli.)
- **Vite 8 IS rolldown-vite**: esbuild is not installed, `minify: "esbuild"` errors, and the
  top-level `esbuild` config option (incl. `keepNames`) is a no-op for the minify pass.
- **WebGL screenshots**: full-page `page.screenshot()` captures a blank frame (drawing buffer is
  cleared after compositing without `preserveDrawingBuffer`). Screenshot the canvas ELEMENT
  (`locator("#game-canvas").screenshot()`) — the smoke/capture tooling and template tests do.
- **`Phaser.Scene` already owns `input`** (the InputPlugin); naming a scene property `input`
  breaks typing. The template uses `controls`.
- `Create.GenerateTexture` was removed in v4 — procedural textures go through
  `Graphics.generateTexture` (see the template's `src/render/textures.ts`).
- **A turned phone can leave the canvas at its old size (Phaser 4.2.0 and earlier).** When the
  orientation event comes before `resize`, the Scale Manager redraws with the old size and stores the
  new one, so its own check finds nothing to do. Part of the screen stays empty and taps miss until the
  next turn. Seen with 4.2.0 in an Android app (8 of 58 turns, `Scale.RESIZE`); 3.80 to 4.1
  hold the same code, for every scale mode that follows its parent. Fixed in 4.2.1: update a Phaser 4
  game (`npm install phaser@^4.2.1`). In a game that must stay on an older version, call
  `this.scale.getParentBounds(); this.scale.refresh();` from a `window` `resize` listener, as 4.2.1 does.
