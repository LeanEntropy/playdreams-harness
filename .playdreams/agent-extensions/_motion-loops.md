<!-- on-demand: Load when choosing or implementing a looping background / shape animation (menu, title, loading, ambient) in any engine. -->
# Motion Loops — seamless loops drawn in code

Source: Scenario, "Motion Loops" exploration and its agent skill
(<https://www.scenario.com/explorations/motion-loops/>, fetched 2026-11-06). Method summarised here
in our words; no source code is vendored. The source targets video, so its render pipeline (MP4
export, motion blur) is left out. What carries over to games is the loop contract and the patterns.

## What it is, and when to pick it

A motion loop is a short program: `draw(t)` paints the frame at `t` seconds, and every motion repeats
on a period that divides the loop length (12 s). The frame at 12 s *is* the frame at 0 s, so it loops
with no seam. Nothing is generated, so nothing warps or flickers. Change one palette colour and it
rebrands. It renders sharp at any size and costs no assets.

| The moment needs | Use |
|---|---|
| A living background behind a menu, title, loading or level-select screen; a "dead" idle screen; a shape animation (loader, check-draw, pop) | **a motion loop** (`recipe: motion-loop-catalog`) |
| A painted character in motion (idle, walk, attack, death) | frame sequence (`_video-to-frames.md`, `sprite_loop.gd`) |
| A burst, trail or confetti tied to an event | particles (`vfx-manager`, `particle-*`) |
| Glow, dissolve, a full-screen wash | shader |

Don't make a loop with a video model. A generated clip's last frame rarely meets its first exactly.
Keep the loop in code and use GenAI only for a subject you composite over it.

## Families (80 named loops in the source)

Pick by name in the plan (`params.loop`). The names describe the motion, so any engine can build one.

- **Backgrounds — Depth:** perspective-floor, grid-tunnel, wave-mesh, dot-tunnel, infinite-zoom, warp-stars, iso-cubes, tilted-rings.
- **Backgrounds — Lines:** speed-lines, sine-stack, line-burst, flow-lines, stripe-twist, moire, scan-bars, contours.
- **Backgrounds — Dots:** halftone-wave, halftone-bloom, dot-ripple, phyllotaxis, polka-drift, dot-sweep, pixel-rain, orbit-dots.
- **Backgrounds — Shapes:** bauhaus-grid, truchet-flow, circle-pop, floating-shapes, kaleidoscope, shape-tunnel, confetti-fall, pinwheels.
- **Backgrounds — Minimal:** breathing-circle, split-panels, arc-rotation, sliding-stripes, nested-squares, soft-orbs, single-wave, quarter-turns.
- **Shapes — Morph:** circle-to-square, shape-cycle, blob-morph, split-merge, paper-fold, star-morph, corner-twist, flip-tiles.
- **Shapes — Bounce:** bounce-drop, squash-stretch, elastic-pop, pendulum, jelly-wobble, spin-snap, slide-through, heartbeat.
- **Shapes — Burst:** confetti-burst, shape-explosion, firework, bubble-pop, shockwave, radial-fan, particle-orbit, spiral-out.
- **Shapes — Rhythm:** domino-fall, wave-dots, grid-cascade, equalizer, shape-parade, stack-up, stair-hop, loader-dots.
- **Shapes — Draw:** squiggle-draw, circle-draw, check-draw, underline-swipe, arrow-draw, spirograph, path-follow, infinity-draw.

Backgrounds are full bleed and never fully still for a whole second. Shape loops have one subject
(or a small group) at 30–45 % of screen height with room around it, and they may hold.
Restraint is still feel: one loop behind a screen, low contrast behind text, never under active play.

## The contract (all engines)

- The frame depends on `t` alone, `t` in `[0, 12)`. No `random()`, no wall-clock time, no state
  carried between frames.
- Every period divides 12: **1, 1.5, 2, 3, 4, 6, 12 s**. `phase(t, period, offset)` = `fract(t/period + offset)`.
- Scrolls move a **whole number** of pattern repeats per period. A fractional repeat jumps at the seam.
- Variety comes from `rand(i, salt)`, a fixed hash per element index, with a different salt per property.
- Size in `u = height / 100`; take counts from width. Then the loop works at 16:9, 9:16, 1:1 and thumbnail size.
- Colours come only from the palette (`bg`, `fg`, `fg2`, accent) taken from `art-direction.json`.
  If a loop loses contrast, change the tone (dark / accent / light background). Don't add a colour.
- Never crossfade the ends to hide a seam. Fix the period.

## Patterns that close the loop

- **Stream toward camera:** row depth `z = k + 1 - phase(t, 1.5)`, so the rows move exactly one
  spacing per period. Project once (`y = horizon + f / z`), draw far to near, fade rows in at the horizon.
- **Surge:** warp time, not speed: `tw = t + a·sin(2π t / 6)` with `a·2π/6 < 1`. Phases computed from `tw` still close.
- **Wander:** `loopNoise(t, salt, period)`, a sum of sines on a circle (drift, sway, breathing).
- **Rotation:** a full turn per 12 s is `2π·t/12`. A shape with `n`-fold symmetry only needs `2π/n` per period.
- **Stagger:** offset each element's phase (`phase(t, 3, i·0.12)`), or offset by position for a wave across a grid.
- **Windows:** `win(p, a, b)` is 0 before a, rises 0→1 between a and b, then holds at 1. Chain
  windows for anticipation → action (overshoot) → exit → hold. End each cycle exactly where it started.
- **Springs:** any after-shake must reach exactly 0 before the cycle ends.
- **Hide the seam in a hold:** offset the timeline so 12 s lands where nothing moves.

Motion: anticipation before big moves, overshoot after (`outBack`, spring), squash and stretch that
keeps volume (`sx = 1 / sy^0.75`), constant speed only for scrolls, a contact shadow to ground a
bounce. Curves: `_easing-functions.md`.

## Implementing per engine

| Engine | How |
|---|---|
| **Godot** | `get_system_recipe motion-loop-catalog`: a `MotionLoop` Node2D with helpers (`phase`, `win`, `rand`, `loop_noise`, eases) and five built-in loops (breathing_circle, dot_ripple, perspective_floor, bounce_drop, loader_dots). Add a loop as a match arm. Put it on a CanvasLayer below the UI. Web-safe (draw_* only). |
| **Unity** | A MonoBehaviour that keeps `t = (t + Time.deltaTime) % 12` and sets transforms / `LineRenderer` points / material floats from `t` in `Update`, with the same helpers ported to C#. For a full-bleed pattern, use a Shader Graph material driven by a `_LoopT` float (not `_Time`, so it stays pinnable). No VFX Graph. |
| **Phaser** | One `Graphics` object: `clear()` and redraw from `t` in `update()`. Or tweens whose durations divide 12 s with `repeat: -1`, since tweens loop cleanly if their periods divide the loop. |
| **three.js** | Set mesh transforms and uniforms from `t` each frame, or use a full-screen quad shader with a `uLoopT` uniform. |

Expose `freeze_at` (pin `t`) in every engine. It drives stills, the seam check and reduce-motion
(freeze on a hold rather than removing the background).

## Verify

- **Seam:** capture at `t = 0` and `t = 12` (they must match), and at 11.9 / 11.95 / 0 / 0.05.
- **Motion:** burst-capture, then `motion-verdict.mjs` must report `motion`, not `static`. Sample
  inside one cycle: stills every 1.5 s show only two poses of a 3 s cycle.
- **Aspect:** check the target aspects and a small size. A loop that only works at one aspect isn't done.
- **Budget:** keep a frame under ~2,000 primitives and a few ms on web/mobile. Very fast moves strobe,
  so slow them down.
- A designed snap (a pop, a burst) changes a lot in one or two frames on purpose. Look at the frames
  before calling it a bug.
