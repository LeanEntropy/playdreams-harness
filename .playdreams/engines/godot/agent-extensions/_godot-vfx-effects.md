<!-- on-demand: Load when implementing a vfx-plan.json entry in Godot — routes a plan effect to the concrete bundled recipe/shader. -->
# Godot VFX Effects — implementation router

Turns one `vfx-plan.json` effect into engine code. **This doc does NOT re-document the recipes** — it
routes you to the bundled one, then you `get_system_recipe <id>` (engineering MCP) for the actual
scene-tree + GDScript. Reuse-first: point at the bundled effect; author from scratch only when nothing
covers the moment. Shader web-safety details live in `_godot-shader-specialist.md` — read it before any
`.gdshader` work.

**How strong, how long, in what order**, flash limits and reduced motion: `../../../agent-extensions/_game-feel.md`.
Read it before choosing a number.

Easing/interpolation curves for any tween juice: `../../../agent-extensions/_easing-functions.md`
(engine-agnostic catalog + Godot `TRANS_*`/`EASE_*` mapping).

## Plan `kind` -> bundled recipe (use `get_system_recipe <id>`)

| Plan effect | Bundled recipe id | What it gives |
|---|---|---|
| `code` — shake / freeze / flash / hit-feel / combo / trails | **`vfx-manager`** | VFX + EnvVFX autoload singletons: ~40 one-call methods — `screen_shake`, `freeze_frame`, `flash_white`, `critical_hit`, `spawn_particles`, `spawn_combo_ring`, `spawn_damage_number`, `create_dash_trail`, `create_fireflies`, `create_falling_leaves`, weather/spell effects. CPUParticles2D-based (web-safe); one GPU path (`create_magic_aura`) has a documented web fallback. |
| `code` — camera shake, for every effect | **`screen-shake`** | `ScreenShake.play(camera, pixels, seconds, tilt)` — the one shared shake; `vfx-manager` and `juice-animation-catalog` need its script. Smooth, sized in pixels on a screen whose shorter side is 720, returns to centre, plays during a hit freeze, off with reduced motion. Never write a second shake. |
| `code` — game-feel tween juice (pulse, squash, pop) | **`juice-animation-catalog`** | static tween helpers for common game-feel animations (the combo pulse / color-tier feel). Deeper doctrine: the `game-juice-polish` design-doc (see below). |
| `code` — springy UI / bouncy button / jelly-squish | **`spring-property-effect`** | spring for any Vector2 (+ float) property — swings per second plus `BOUNCY` / `LIVELY` / `EXACT`, the same at every frame rate. Pure code, web-safe (Juicee port). |
| `code` — "bounce back" on a blocked action | **`nudge-feedback-animation`** | shake/nudge feedback when an action is rejected. |
| `text` — floating score / value | **`score-popup-effect`** | rise-and-fade floating score label. |
| `text` — dialogue / intro char-by-char reveal | **`typewriter-text-reveal`** | Label / RichTextLabel typewriter via `visible_characters`, optional per-char blip + skip-on-input. Web-safe (Juicee port). |
| `particle` — celebration / confetti / collect burst / victory sparkle | **`particle-confetti-celebration`** | multi-color confetti + coin/star collect burst + victory sparkle. CC0 textures optional, textureless-capable. |
| `particle` — impact / magic / trail (if not via `vfx-manager`) | **`particle-combat-impact`**, **`particle-magic-spell`**, **`particle-movement-trail`** | standalone CPUParticles2D effects (web-safe fallbacks the `vfx-manager` addon-free path uses). |
| `code` — zero-cost impact / crit / parry ring | **`impact-ring-effect`** | expanding `Line2D` ring + radiating spikes drawn on the hit — no texture/shader/particle. Distinct from `vfx-manager.spawn_combo_ring` (CPUParticles2D). Web-safe (Juicee port). |
| `code` — seamless looping background / shape animation (menu, title, loading, ambient) | **`motion-loop-catalog`** | `MotionLoop` Node2D: a pure function of a 12 s clock, helpers `phase`/`win`/`rand`/`loop_noise`, five built-in loops; `params.loop` names one of the 80 in `../../../agent-extensions/_motion-loops.md`. Zero assets, web-safe. |
| `code` — match/clear windup sequence | **`match-animation-windup`** | orchestrated windup→resolve animation sequence for a pair/clear. |
| `shader` — glow, outline, dissolve, post-process, palette, CRT, fire/smoke, transitions, water, UI bars | the **`godotshaders-*`** family (below) | ~10 curated shader packs indexed by tag. |
| `art` — a PAINTED character in motion: idle/walk/hover loop, attack, death burst | **bundled code-templates** `sprite_loop.gd` / `sprite_death.gd` (below) | frame-sequence playback of `f_001.png, f_002.png, …`. NOT for ambient motion — that stays `code`/`particle` above. |

**Frame-sequence sprite animation (`.playdreams/code-templates/`)** — the one `art`-kind effect that
needs a playback node rather than a recipe. Copy into `<gameDir>/scripts/fx/`:
**`sprite_loop.gd`** (`SpriteLoop` — looping frames with a rest frame, a `loop_start` lead-in,
per-instance swarm desync, reduce-motion aware) and **`sprite_death.gd`** (`SpriteDeath` — one-shot at
a world position that frees itself, with a static cache and background `prewarm()`). Both load until a
frame index is MISSING, so art is drop-in and an empty folder degrades to a still. **Parent a one-shot
to the room, not the dying entity**, and **prewarm at spawn** — loading a 70-frame sheet on the frame
something dies measured 219 ms (13 dropped frames) and reads as a mysterious particle spike. Producing
those frames from an AI video clip is Jen's `video-to-frames-import` skill
(`../../../agent-extensions/_video-to-frames.md`).

**Bundled `godotshaders-*` shader packs** (`get_system_recipe <id>`; all `system: visual_effects`):
`godotshaders-outlines-glow` · `godotshaders-postprocess` · `godotshaders-color-grading` ·
`godotshaders-crt-retro` · `godotshaders-fire-smoke-procedural` · `godotshaders-transitions` ·
`godotshaders-2d-special` · `godotshaders-ui-effects` · `godotshaders-water-fluid` ·
`godotshaders-sky-atmosphere`. Search by tag: `search_recipes` with `category:shader` (or query a tag
like `glow`, `dissolve`, `vignette`).

**`game-juice-polish`** is a **design-doc** (`resources/design-docs/game-juice-polish.md`), not a
`get_system_recipe` recipe — read it for the combo-pulse-with-color-tiers doctrine; implement the feel
with `juice-animation-catalog` + `vfx-manager`.

## Web-safety (HTML5 GL-Compatibility renderer)

If `vfx-plan.webSafe` (or the project targets web): **GL Compatibility / WebGL2 only.** Prefer
**CPUParticles2D** over GPUParticles2D (the `vfx-manager` combat/UI/movement path is already CPU-based).
No compute shaders, no `CompositorEffect`, no SDFGI/volumetric — use a full-screen `ColorRect` +
`canvas_item` shader for post-process. Frame budget: particles/VFX **1-2 ms** of the 16.6 ms web frame.
Full renderer limits, the frame-budget table, and shader anti-patterns are in `_godot-shader-specialist.md`.

## Porting a Unity ParticleSystem to CPUParticles2D

**Everything decidable is code — use `.playdreams/scripts/unity-vfx-convert.mjs`, never hand math:**
world scale `k = viewportHeightPx / (2 × orthographicSize)` px per unit; canvas ratio
`godotWidth / canvasRefWidth`; `crossCheck()` (throws when the camera, canvas and a known sprite size
disagree — run it first); gravity `gravityModifier × 9.81 × k` (world-space, never canvas-scaled);
`startSpeed`/`startSize` × canvas ratio; `simulationSpeed` baked in (lifetimes ÷ s, speeds × s, gravity
× s²) — `convertParticleSystem()` does all of it. `percentGoneAt()` gives the % of pieces gone at time
t from a 60 fps trajectory: compare it against the Unity clip's timing.

Two fits have no exact mapping — approximate, then confirm with `percentGoneAt()` against the footage:
- **Limit Velocity "dampen"** is a per-frame exponential pull toward the limit; Godot's `damping` is
  linear (px/s²) and has no equivalent. Do not port it as `damping` — use the field-proven fix below
  (damping 0, fitted constant gravity g′).
- **Random Velocity over Lifetime** has no CPUParticles2D equivalent. Sample the Unity ranges in a
  60 fps simulation, then fit `initial_velocity` min/max + `spread` (damping stays 0) so the spread of
  end positions and the gone-% at key times match.

**Field-proven fixes (a shipped tile game's pair-clear burst):**
- **Damping kills drift — the "arrow".** Godot `damping` slows the WHOLE velocity, so it eats the
  sideways spread along with the fall; after ~0.1 s only gravity is left and pieces rise and fall in a
  thin column. Unity's dampen does not touch the velocity-over-lifetime term. When the drift matters,
  set damping 0 and **fit a constant gravity g′** (least squares on the drag-limited fall over the
  effect's visible window). Give each piece an independent drift with x and y drawn **separately**, via
  `EMISSION_SHAPE_DIRECTED_POINTS` (a table of ~256 spawn-point/drift pairs, direction = the drift,
  speed 1), and a **piece-sized spawn area**, never a single point.
- **Serialized parameters can mislead; footage decides.** A start-speed read from asset data as "out
  of plane" was wrong — the recording showed chips thrown up. Fit the motion from a screen recording:
  diff each frame against a clean post-burst frame, take connected components, fit the median chip
  track with `y = v₀t + ½gt²`, and measure half-width over time; then capture your build and measure
  it with the same tool.

**Match/clear burst shape (tile and match family):** the matched pieces **break apart** — chips are
polygon chunks of the piece's own body in its own colours (*example:* ≈60% back colour, 40% face),
launched up from the match point, tumbling, then falling through the board and **leaving the bottom
of the screen rather than fading mid-air**. Chip sprites: 4–6 flat body chunks with a thin lit rim,
~64 px, neutral grey for tinting. Gem shards or sparks read as a different effect. *Example values
(720 px-wide canvas, 30 fps footage): ≈200 chips, median launch −850 px/s (−690…−1010), g ≈ 3400 px/s²,
x drift ±150 px/s, life ≈1.45 s, spawn ≈ one slot wide.*

## Lit 2D sprites (normal maps)

A normal map for a sprite or background comes from `art-gen.mjs generate --perceive normals`
(`_art-perception.md`): OpenGL Y+, use it as `CanvasTexture.normal_texture` with a `PointLight2D`.

## External libraries (ONLY where the bundled set falls short)

Pointers, not vendored — pull the specific effect, keep the license.

- **haowg/GODOT-VFX-LIBRARY** (MIT, Godot 4.5+) — the upstream of `vfx-manager`; pull it when you need
  effect scenes/methods beyond the bundled ~40. `plan.recipe: godot-vfx-library`.
- **Kelpekk/Juicee** (MIT, Godot 4.3+) — a 94-effect, actively-maintained juice plugin with
  autoload / per-node / visual-graph workflows: spring physics, `Line2D` impact rings,
  `WorldEnvironment` post-process, and audio-bus effects well beyond tweens. Already cherry-picked
  into the bundled set: `spring-property-effect`, `typewriter-text-reveal`, `impact-ring-effect`
  (new recipes), plus the `vfx-manager` time-scale-ramp and `sfx-variation-manager` low-pass
  fold-ins. Pull further effects from the repo and keep the MIT header in each vendored `.gd`.
  `plan.recipe: juicee`. **Caveat:** its full-screen **shader** effects use `hint_screen_texture`
  and may NOT run on the web / GL-Compatibility renderer — verify before web use.
- **CC0 Particle Pack** — particle textures/sprites for confetti/celebration art assets (route
  art sourcing through Jen's CC0 Assets Library path). `plan.recipe: cc0-particle-pack`.

The write-time hook checks every written `.gd`. Visible effect → runtime gate (`boot-smoke`) →
`run-capture.mjs` → Jen Visual Scorecard (category 8 VFX/motion). Never let a particle/glow hide missing
authored geometry (a Scorecard Automatic Failure). **Motion proof (offer):** burst-capture the moment
(`run-capture.mjs <scene> <label> --burst 6`) → `motion-verdict.mjs <frames...> --sheet <out>.png` —
`static` means the effect is DEAD even though the still looked fine; attach the contact sheet to Jen's
review (see the vfx-plan-generation skill, "Verifying the juice").
