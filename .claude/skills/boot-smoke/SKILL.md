---
name: boot-smoke
description: Runtime gate for a visible Godot feature — GUT boot-and-soak smoke via run-smoke.mjs (real main scene, seeded state, screen walk); zero runtime errors tolerated. Run after building or changing a visible Godot feature, before calling it done.
---
<!-- GENERATED from .playdreams/engines/godot/skills/boot-smoke/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Godot boot-and-soak smoke — "test like a user"

`validate` proves the project **parses**; `capture-screenshot` proves a screen **looks** right. Neither
proves it **runs**. This is the missing runtime gate: it verifies a feature the way a human tester would —
boot the real game, reach the screen through the real navigation on representative state, and fail on any
runtime error along the way.

## Why this exists (the trap it prevents)

Verifying a screen by **teleporting** straight to it + a single screenshot, on **empty / cheat** state,
misses bugs that only fire on the **real boot path** (an `_process()`-driven first-time popup that nil-
crashes), only show on **progressed** state, or fire **outside** the moment you checked. Captured from
real use (`.playdreams/var/tracking/harness-insights.jsonl`). The fix is a standing gate.

## THE GATE

> **A Godot screen/feature is NOT verified until a boot-and-soak GUT smoke test passes with ZERO
> runtime/script errors AND ZERO unallowlisted runtime WARNINGS on a real boot + navigation run
> with SEEDED representative state.**
> Never sign off from a teleport-only jump, empty/cheat state, or a single-moment check.

## Run it

```bash
# Step 0 (cheap, fails fast): unresolved preload()/load() paths crash boot — catch them
# before paying for a real engine boot. Pass the .gd files your change touched. Route this
# audit at the file-audit (haiku) tier via model-router.mjs.
node .playdreams/scripts/arch-lint.mjs <changed .gd files>   # exit 1 = a bad res:// path
# The runner: GUT headless run + exit-code gate + stderr error-scan + the warning floor
# (allowlisted warnings only) + the progression floor.
node .playdreams/scripts/run-smoke.mjs res://tests/integration/test_boot_smoke.gd
# -> {"status":"ran","ok":true,...}  exit 0 = gate passed; ok:false / nonzero exit = a runtime error;
#    status:"hollow" = the smoke ran but proved nothing (see "Progression floor");
#    status:"warnings" = an engine warning nobody allowlisted (see "Warning floor").
# The GUT SUITE (the `tests` half of the turn-end gate — same runner, different section):
node .playdreams/scripts/run-smoke.mjs --record-tests            # full res://tests/ suite
```

**The runner writes the record.** In `.playdreams/var/state/feature-verify.json`, the boot smoke stamps
`smoke` and only the full suite with `--record-tests` stamps `tests`. With that flag, a file or subdirectory
leaves the record unchanged. Each stamp includes the active `feature.id` and run time.
`run-capture.mjs` does the same for `capture`. The turn-end Stop
gate reads exactly those records, re-judges the recorded PNG, and rejects any record that belongs to a
previous feature or ran before the last `reviewed→fixed` change. Hand-typing `{smoke:{ok:true}}` is not a
shortcut — it is the thing the gate exists to catch.

**Isolated `user://` (opt-in, OFF by default):** `--isolate-user`, `PLAYDREAMS_ISOLATE_USER=1` or config
`runners.isolateUser: true` runs the smoke (and its import pass) against a private temp `user://`, so it
never reads or overwrites the real save data. Only `APPDATA` / `XDG_DATA_HOME` / `HOME` (Windows / Linux /
macOS) is redirected; macOS is `isolation.broad: true` (HOME hides everything else too). The tradeoff: the
run starts with no save and no `user://` config — seed what the smoke needs in the test, never rely on a
prior run. Isolated runs log to `.playdreams/var/state/isolation-validation.json`. `isolation.userFilesWritten`
only observes that the game wrote files under the private root — a file on disk is never proof a save
reloads. `savePersistedWithinRun` (smoke runs leave it `null`) is measured only by the opt-in
`node .playdreams/scripts/run-save-probe.mjs`: one Godot process saves through the game's hook, a SECOND
process on the same isolated `user://` loads through its reader, and the state digests are compared.
Declare the hooks in `.playdreams/config.json`: `"persistence": {"saveProbe": {"target": "/root/SaveManager"
| "res://tests/save_hooks.gd", "snapshot": "<method returning plain data>", "save": "<method>", "load":
"<method>", "mutate": "<method moving the state off a fresh boot>"}}`. Equal digests → `true` (exit 0);
different → `false` (exit 1); no hooks, a failed step, a runtime error, a stale digest file, or a saved
state equal to a fresh boot's (declare `mutate`) → `null` (exit 2, unverifiable).

**Read-only views stay read-only:** `run-save-probe.mjs --views` digests the domain state, opens and closes
each declared view in one isolated process, and fails (exit 1, naming the view) when a digest changes.
Declare them: `"persistence": {"readOnlyViews": {"open": "<method(view)>", "close": "<method(view)>",
"views": ["stats", …], "viewTarget"?: "/root/<UI node>"}}` — `target`/`snapshot` default to `saveProbe`'s.

`_process` / `_ready` fire headless (only DisplayServer + RenderingServer are stubbed), so the boot path
runs. Project autoloads initialize at GUT startup, so the router is reachable at `/root/<Router>`.

## Progression floor (a smoke that verifies nothing is NOT a pass)

An unfilled scaffold boots, walks nothing, and exits 0 — `ok:true` on a smoke that proved nothing. So the
soak must **print a machine line** the runner scans:

```
[SMOKE-PROGRESS] screens=<n walked> stateDelta=<true|false>
```

- `stateDelta=false` → the runner returns **`ok:false, status:"hollow"`**, always. A soak in which no
  runtime state changed is a no-op smoke.
- **line absent** → an ad-hoc run still passes but prints a loud, actionable warning; once a feature is
  actually marked `done`, the missing line **blocks** the turn (a missing line cannot be distinguished
  from a no-op smoke). **Migrating an existing project: add the one `print()` below to your soak test.**
- Errors always dominate: a real `SCRIPT ERROR` is reported as an error, never relabelled "hollow".

## Warning floor (a warning nobody reads is not a gate)

`push_warning` / `USER WARNING` / `WARNING` lines used to be scanned by nothing, so a game warning
about five flat colour families passed this gate GREEN and shipped visibly broken. Every warning line
in the engine output must now be **explicitly tolerated**, or the smoke fails.

- The allowlist is **data, in two layers**: the shipped default
  `.playdreams/scripts/smoke-warning-allowlist.json` (deliberately near-empty — headless/import
  ENVIRONMENT noise only), plus the project's own
  `.playdreams/config.json` -> `smokeWarnings.allow` (project-owned, never rewritten by an update).
  Entry shape: `{ "match": "<case-insensitive substring>", "reason": "..." }` or
  `{ "regex": "<JS source>", "flags": "i", "reason": "..." }` — a reason is mandatory.
- An unallowlisted warning -> **`ok:false, status:"warnings"`**, with the offending lines on stderr
  and in the record. **Fix the warning first**; add an allowlist entry only when it is genuinely
  benign, and say why in `reason`.
- An unreadable/malformed default allowlist -> **`ok:false, status:"warnings_unverifiable"`**: the
  warnings were not judged, and an unjudged set is `unverifiable`, never a pass (verdict contract).
- The verdict travels in the `smoke` record of `feature-verify.json` as
  `warnings: {status, checked, allowed, offenders}` — gate evidence, not console text.
- Errors still dominate: a `SCRIPT ERROR` is reported as an error, never relabelled "warnings".
- The no-GUT **boot-only** fallback reads warnings on exactly the same terms.

## Scaffold (`res://tests/integration/test_boot_smoke.gd`, fill the `TODO(project)` blanks)

```gdscript
extends GutTest
# "Test like a user" boot-and-soak smoke test. Loads the REAL main scene, seeds representative state,
# walks the core screens via the ROUTER (method calls — synthesized input does NOT propagate under
# --headless), soaking so _process-driven first-time triggers fire. GUT auto-FAILS on any engine/script
# error; we also assert zero push_errors and no orphan leaks. Run headless via run-smoke.mjs.

const MAIN_SCENE := "res://Main.tscn"                # TODO(project): the real boot/main scene (or your
                                                     #   Loading scene that boots to it).
const ROUTER_PATH := "/root/Router"                  # TODO(project): the navigation autoload node path.
const SEED_METHOD := "debug_seed_tester_profile"     # TODO(project): seeds a representative save
                                                     #   (currencies, unlocks, roster, a first-time-due flag).
const GOTO_METHOD := "goto"                           # TODO(project): the router's "navigate" method.
const MAIN_SCREEN := "home"                           # TODO(project): main screen id (the soak target).
const SCREENS := ["home", "campaign", "collection", "inventory", "home"]  # TODO(project): core screens.
const SOAK_SECONDS := 3.0

var _main: Node

func before_all() -> void:
	# Bring up the real main scene under the test tree. Autoload managers already initialized at GUT
	# startup; add_child triggers _ready on the real UI, then the router drives navigation.
	var packed := load(MAIN_SCENE) as PackedScene
	assert_not_null(packed, "main scene %s failed to load" % MAIN_SCENE)
	if packed != null:
		_main = packed.instantiate()
		add_child_autofree(_main)
		await wait_seconds(0.5)   # let _ready / boot settle

func _router() -> Node:
	var r := get_node_or_null(ROUTER_PATH)
	assert_not_null(r, "router autoload %s not found" % ROUTER_PATH)
	if r != null and r.has_method(SEED_METHOD):
		r.call(SEED_METHOD)
	return r

# CORE GATE: boot -> seed -> main screen first-time-trigger soak, zero runtime errors.
func test_boot_and_soak_main_screen() -> void:
	var r := _router()
	if r == null:
		return
	r.call(GOTO_METHOD, MAIN_SCREEN)
	await wait_seconds(SOAK_SECONDS)   # let _process-driven first-time triggers fire.
	assert_push_error_count(0, "push_error during boot/soak")
	assert_no_new_orphans("boot/soak leaked orphan nodes")

# SCREEN WALK: visit each core screen on the seeded state; GUT auto-fails on any error.
func test_walk_core_screens() -> void:
	var r := _router()
	if r == null:
		return
	# A one-screen SCREENS list is a scaffold that was never filled in — the walk must actually walk.
	assert_gt(SCREENS.size(), 1, "SCREENS must include at least one screen beyond the entry (fill the TODO)")
	var before := GameState.snapshot()
	var walked := 0
	for screen in SCREENS:
		r.call(GOTO_METHOD, screen)
		await wait_seconds(0.5)        # let the screen's _process tick.
		walked += 1
	var after := GameState.snapshot()
	assert_push_error_count(0, "push_error while walking screens")
	assert_no_new_orphans("screen walk leaked orphan nodes")
	_report_progress(walked, JSON.stringify(after) != JSON.stringify(before))

# PROGRESSION: prove the game ADVANCED during the soak, not just "scene loaded". Reads the uniform
# GameState autoload (engine metrics + any registered gameplay scalars). A scored game MUST call
# GameState.set_state_provider(...) in its main scene, or the state delta below cannot be proven and
# the runner returns status:"hollow".
func test_state_advances_during_soak() -> void:
	var before := GameState.snapshot()
	for _i in range(30):
		await get_tree().process_frame
	var after := GameState.snapshot()
	assert_gt(after["frames"], before["frames"], "process frames did not advance during soak")
	assert_gt(after["nodes"], 0, "scene tree is empty after boot")
	# REQUIRED (the progression floor): a real runtime state delta, not just ticking frames.
	var delta := JSON.stringify(after) != JSON.stringify(before)
	assert_true(delta, "no runtime state changed during the soak — register GameState.set_state_provider(func(): return {...}) in the main scene")
	_report_progress(0, delta)

# The machine line run-smoke.mjs scans (see "Progression floor"). WITHOUT it the runner cannot tell a
# real smoke from a no-op one, and the turn-end gate blocks a feature marked done.
func _report_progress(screens: int, delta: bool) -> void:
	print("[SMOKE-PROGRESS] screens=%d stateDelta=%s" % [screens, str(delta).to_lower()])

# SELF-TEST: proves the gate trips. push an error, then mark it handled by asserting it — REMOVE the
# assert and GUT auto-fails the test (which is the point: a real runtime error fails the gate).
func test_gate_catches_a_push_error() -> void:
	push_error("boot-smoke self-test injected error")
	assert_push_error("boot-smoke self-test injected error")
```

## Wiring into a project (once)
1. Have GUT installed (`addons/gut/`); place the test at `res://tests/integration/test_boot_smoke.gd`.
2. Add a public **seed** method (representative save) and confirm your **router** exposes a navigate
   method + is an autoload. These double as the hooks for any interactive driving.
3. Run `node .playdreams/scripts/run-smoke.mjs` as the runtime gate before `capture-screenshot`.
4. **Register a state provider** in the main scene's `_ready()` —
   `GameState.set_state_provider(func(): return {"score": _score, "lives": _lives})` — so
   `test_state_advances_during_soak` asserts gameplay *progressed*, not just that frames ticked.
   Without it the state delta is unprovable and the runner reports `status:"hollow"`.
   Harness install/update (and `apply-template`) ship `autoloads/game_state.gd` and register it as `GameState`. If
   the game already registers its own `GameState`, the harness leaves it alone — give yours
   `snapshot() -> Dictionary` and `set_state_provider(Callable)`.
5. Keep `_report_progress()` (the `[SMOKE-PROGRESS]` print) in both tests — it is what the runner's
   progression floor reads.

## Touch/input matrix (only when `scope-state.targets` includes android/ios)
Mobile targets add a **touch replay** to the screen walk — the double-fire class
(`emulate_mouse_from_touch` sends a touch AND an emulated mouse event; a handler reacting to both
fires twice, invisible on desktop) otherwise ships to the APK unseen. Copy the shipped
`.playdreams/code-templates/TouchInputHelper.gd` into `tests/`, then per walked screen assert
single-fire on the primary control: `TouchInputHelper.tap_with_mouse_emulation(btn, center)` +
a counter `assert_eq(n, 1)` — full pattern + swipe/drag helpers in `_gut-testing.md`
("Touch/input matrix"). Runs inside this same gate; SKIP entirely when no mobile target is declared.

## Notes
- **Soak, don't teleport-only:** the soak window is what lets `_process`-driven first-time triggers fire —
  that is the class of bug a teleport + screenshot misses.
- **Ordering:** if a later test relies on first-time init that an earlier test already consumed, run the
  screen-walk in its own `run-smoke.mjs` invocation for a deterministic per-screen result.
- Use a GUT release matching your Godot minor: GUT 9.6 for 4.6, GUT 9.7+ for 4.7+. Error-tracking asserts: GUT docs → Error-Tracking / Memory-Management.
- **Regression cost, not just errors:** this gate proves the feature *runs*; the `perf-gate` skill
  (`run-perf.mjs`) proves a change did not *regress* CPU/logic/memory cost (a headless proxy). Run it after
  a perf-sensitive change.
