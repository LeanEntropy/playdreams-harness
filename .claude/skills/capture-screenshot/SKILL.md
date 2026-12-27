---
name: capture-screenshot
description: Capture a screenshot of a deliberately-constructed game state to visually verify an implementation. Use after building a visually-observable feature.
---
<!-- GENERATED from .playdreams/engines/godot/skills/capture-screenshot/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Capture Screenshot

Visually verify that a feature looks right by making the game screenshot itself
in a known state, then reviewing the image.

## When to Use

- After implementing a feature with a visible result (UI, sprites, layout,
  animation, effects, positioning).
- When the compile gate (`validate` skill) passes but you still need to confirm the game
  *looks* correct.
- NOT for pure logic with no visual output — use GUT tests for that.

## How It Works

Only Godot can read its own viewport, so the game screenshots itself. You place
a `Screenshot.capture("<label>")` call where the feature is visible; the runner
launches Godot, the call saves a PNG and prints a marker, and you review the PNG.

## Steps

### 1. Classify the feature

- **Static** — visible the moment a scene loads (new HUD element, spawned
  entity, level layout, recolor). The capture scene is the real scene itself.
- **Behavior** — only visible in a dynamic state (player mid-jump, hit effect,
  enemy aggro). The capture scene is a small purpose-built scene.

### 2. Build the capture point

Pick a kebab-case `<label>` describing the shot, e.g. `health-bar`,
`player-double-jump`.

**Static case** — insert one temporary line into the relevant script's
`_ready()`:

```gdscript
func _ready() -> void:
	# ... existing code ...
	Screenshot.capture("health-bar")
```

**Behavior case** — create `tests/visual/<label>.tscn` with a root `Node2D`
whose script is `tests/visual/<label>.gd`. The driver constructs the target
state **directly** (do not simulate input). Read the real script you are
verifying first, and use its actual method and property names:

```gdscript
extends Node2D

func _ready() -> void:
	var player := preload("res://entities/player.tscn").instantiate()
	add_child(player)
	player.global_position = Vector2(360, 400)
	player.set_state("JUMPING")          # use the real API of your player
	for _i in 3:                         # let the scene settle a few frames
		await get_tree().process_frame
	Screenshot.capture("player-double-jump", false)
	get_tree().quit()
```

### 3. Run the capture

```bash
node .playdreams/scripts/run-capture.mjs <scene> <label> [afterFrames]
```

- `<scene>` — `res://...` path of the scene to run (the real scene for the
  static case; `res://tests/visual/<label>.tscn` for the behavior case).
- The runner passes `--capture=<label>` to Godot; the `Screenshot` autoload reads it and
  fires automatically (you don't need a manual `Screenshot.capture()` call for the static case).
  Harness install/update (and `apply-template`) ship `autoloads/screenshot.gd` and register it as
  `Screenshot`; a game that registers its own `Screenshot` is left alone.
- `[afterFrames]` — optional. Wait N frames before the shot so a scene that **spawns or advances
  state** (instances the main scene, ticks a clock, runs `_ready`) renders first. Default is 2.
  If your capture comes out empty/initial, raise this. The bare `--` separator does NOT forward
  args in Godot 4.6 — the runner passes `--capture=` directly, never after `--`.
- Flags are checked before Godot starts: an unknown flag exits 1. The autoload's own
  `--capture-*` spellings are NOT runner flags — `--capture-ready-timeout=5` is answered with
  "use --ready-timeout" (likewise `--on-ready`, `--after-seconds`, `--burst`, `--interval-frames`,
  `--width W --height H`). A bare game flag (`--level=3`) is rejected with a hint to use `--game-arg`.
- **Game flags.** Each `--game-arg X` forwards exactly ONE value as plain argv (the game reads it via
  `OS.get_cmdline_args()`); repeat it per flag — every value is kept:
  `--game-arg --level=3 --game-arg --seed=7`. A rig that reads `OS.get_cmdline_user_args()` takes
  `--user-arg X` instead (also one value each, repeatable) — the runner passes those after a bare `--`.
- **Window size.** With no `--width/--height` the window is the project's own viewport size, turned
  to its `window/handheld/orientation` (portrait stays portrait). A size taller than the screen
  lifts the OS's height limit first, so the window is not clamped. On Windows the window stays hidden;
  a project set to start fullscreen or maximised shows it for a moment, then captures at the right
  size. A scene that pins its own canvas
  (e.g. `content_scale_size`) saves the canvas size: that is `ok` with a `sizeNote` explaining it —
  unless you passed `--store-dims` (store screenshots must be exact), which keeps it `wrong-size`.
- The runner prints one JSON line, e.g.
  `{"status":"ok","pngPath":"screenshots/health-bar.png"}`. An ok result also carries `size`
  (`{window, canvas, scale}` from the autoload's `[SCREENSHOT-SIZE]` line, or `null` when the game
  did not print one) and the game's FULL `stdout`, so your rig's own markers can be read from it.
- **Element rects.** A single shot also writes `screenshots/<label>.rects.json` (every Control /
  Sprite2D rect in image px; text nodes add text, font px, colour) and the result carries `rects`
  `{status: "present"|"absent", path|why}`. Diagnostic only — a failed dump never fails the capture.
  Consumers: `mobile-ui-check.mjs capture` (text-over-image contrast) and ui-fidelity.
- **Isolated `user://` (opt-in, OFF by default).** By default every run shares the machine's real
  `user://` (saves, settings) with the player and with other runs. `--isolate-user`,
  `PLAYDREAMS_ISOLATE_USER=1` or config `runners.isolateUser: true` gives the run (and its import
  pass) a private temp root, deleted afterwards. Only the user-data root variable is redirected —
  `APPDATA` (Windows), `XDG_DATA_HOME` (Linux), `HOME` (macOS, recorded as `isolation.broad: true`:
  it also hides every other HOME-relative file from the game). **Tradeoff:** the game starts with NO
  prior save or `user://` config, so a capture that needs a seeded save must build that state itself
  (`--game-arg`, a behavior scene); never rely on a save from an earlier run. The result's
  `isolation.userFilesWritten` says whether the game wrote files under the private root (observed,
  not a save+readback); `isolation.savePersistedWithinRun` is **not measured automatically yet** and
  stays `null` until a persistence probe exists — the isolation default flips only on that real
  measurement. Each isolated run is logged to `.playdreams/var/state/isolation-validation.json`.

### Named shots (before/after comparisons)

A label names a file, not a framing. To re-capture the **same frame** before and after a change,
declare it once in `<gameDir>/shots.json` (same file as the web lane; schema + validator:
`godot-shots.mjs`, unknown keys fail closed) and run:

```bash
node .playdreams/scripts/run-capture.mjs --shot hero [--tag before] [--project <dir>]
```

```json
{ "version": 1, "shots": [ { "id": "hero", "scene": "res://scenes/main.tscn",
  "camera": { "node": "View/Camera" }, "viewport": { "width": 1280, "height": 720 },
  "simTimeMs": 2000, "fps": 60, "seed": 1, "input": "frozen" } ] }
```

- `camera`: `{node}` (the scene's own camera, made current) or `{pos:[x,y,z], look, fov}` /
  `{pos:[x,y], zoom}`. `apply`: a `res://….gd` whose `apply(root, shot)` builds state first.
- Deterministic by construction: the harness driver (`godot/shot_driver.gd`, passed by path — no
  autoload, no install, so `--project` works on any Godot project) pins the delta with
  `--fixed-fps`, seeds the global RNG (`RandomNumberGenerator` instances the game `randomize()`s
  are NOT covered), sends no input, advances `simTimeMs × fps` frames and forces one draw.
- Writes `screenshots/shots/<id>[-<tag>].png` + `<png>.json` (shot hash, resolved def, Godot
  version, renderer/adapter, sizes, frame counters, project commit; no timestamp). Same machine:
  two runs are pixel-identical. Another GPU/driver may differ slightly — check the sidecar.

### 4. Review the screenshot

If `status` is `ok`, open the reported `pngPath` with the Read tool and look at
it. Decide whether the feature is correct. **Verify the shot actually CONTAINS the state it
claims to prove** — a capture taken before the scene populated (the empty-first-frame trap) can
look like a clean "success" with none of the intended content. If it's empty/initial, re-run with
a higher `[afterFrames]`.

For a visible **art/UI** feature, the director verdict is the **Visual Scorecard** (`ART_ETHOS.md`), not a free-form look-correct. Jen records it with `node .playdreams/scripts/jen-verdict.mjs --verdict accepted|rejected --png <pngPath> --feature <id>` — only Jen may run it. When a started feature changed Jen-class files (`scenes/ui/`, themes, `art/`…), the turn-end gate blocks `done` until an accepted verdict on the current UI is recorded (`_art-direction.md` § Recording the verdict).

Other statuses:
- `no_marker` — Godot ran and exited without ever capturing. The capture call
  was not reached; check it is on a code path the scene actually executes.
- `timeout` — Godot did not finish within the runner budget (it hung) and was killed with its
  process tree. The budget is `ready-timeout + after-seconds + 10 min`; `--timeout-ms N`
  overrides it. The result carries `elapsedMs` and `stdoutTail` (the last output lines) — read
  them to see where it stalled.
- `error` — Godot crashed or the save failed. Check the `stderr` field. `error: "draw_timeout"`
  means the capture point was reached but no frame was rendered before the autoload's 10 s draw
  deadline, even with a forced draw — the window was not being composited (macOS occlusion, a
  minimized window, a locked screen). The `note` field says so; keep the window unobscured.
- `godot_missing` — Godot is not on PATH (or set `GODOT_BIN`). Report that
  screenshot capture is unavailable; do not treat this as a feature failure.

### 5. Record and clean up

- **Behavior case** — add an entry to `tests/visual/manifest.json`:
  ```json
  { "scene": "tests/visual/player-double-jump.tscn",
    "label": "player-double-jump",
    "description": "Player sprite at apex of second jump",
    "issue": "<feature or bug being verified>",
    "created": "<YYYY-MM-DD>",
    "status": "active" }
  ```
  Keep the scene — it can be re-run later. Delete it (and its manifest entry)
  only when the user explicitly says the issue is resolved.
- **Static case** — remove the temporary `Screenshot.capture(...)` line you
  added in step 2.

## Output Format

Report like the `validate` skill:
- **PASS** — screenshot reviewed, feature looks correct. Include the `pngPath`.
- **FAIL** — feature looks wrong, or capture failed. Explain what you saw.

For a visible **art/UI** feature, the director verdict is the **Visual Scorecard** (`ART_ETHOS.md`), not a free-form look-correct.
