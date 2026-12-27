<!-- on-demand: GUT framework patterns. Read when writing tests. -->
# GUT Testing Framework

> Write tests alongside implementation. Use GUT for all game logic that can be tested headlessly.

You have access to GUT (Godot Unit Test) for testing game logic.

## Running Tests

```bash
# canonical full-suite GUT run (headless) — -ginclude_subdirs is NOT optional, see below
godot --headless -s addons/gut/gut_cmdln.gd -gdir=res://tests/ -ginclude_subdirs -gexit
```

**Always bound a GUT run in wall-clock time.** A test script with a PARSE error never reaches
`gut_cmdln`'s own reporting or `get_tree().quit()` — the headless process hangs **forever**, with
no failure and no output to react to. This bites hardest on a red-first TDD run, which is exactly
when the file under edit is most likely not to parse: the run that is *supposed* to fail instead
stalls the session.

`run-smoke.mjs` is already bounded (`--timeout-ms`, default 10 min, resolving `status:"timeout"`), so
prefer it — one file, any shell (it resolves `GODOT_BIN` itself):

```bash
node .playdreams/scripts/run-smoke.mjs res://tests/test_new.gd --timeout-ms 120000
```

For suite evidence, run `node .playdreams/scripts/run-smoke.mjs --record-tests` without a target.
With that flag a focused file or subdirectory runs checks but leaves the suite record unchanged.

`run-smoke.mjs` also gives every GUT test run a **private `user://`**
by default, so parallel lanes never share one save or `delete_save()` each other's state;
`--shared-user` opts out. A raw `godot` GUT run shares the machine-global `user://` — never run two
in parallel against one project.

A raw `godot` invocation must supply its own bound — and POSIX `timeout` is not on Windows or stock
macOS, so bound it with your tool's own timeout instead.

A run that ends on the timeout is a **parse-error suspect first**, not a slow test — open the file
you just wrote before you tune anything.

**`-gtest` with `-gdir` runs the WHOLE suite.** To run one file, pass `-gtest=<file>` alone, without
`-gdir`.

## The suite must be proven COLLECTED, not just green

A green GUT run is not evidence that your tests ran. Two ways it lies, both observed:

- **`-gdir` walks ONE level.** Without `-ginclude_subdirs`, `res://tests/` collects only the
  scripts sitting directly in it — a whole nested suite is skipped and the run still exits 0.
  A real case reported `ok:true` having executed **zero** tests.
- **A skipped file leaves the pass total intact.** A test script that fails to PARSE (classically:
  a merged `class_name` that is not registered because `.godot/global_script_class_cache.cfg` is
  gitignored) is dropped with a warning; GUT prints the BASELINE totals and "All tests passed".
  The missing file contributed nothing, so the pass count looks right.

Therefore: **assert the SCRIPT count, not the pass total.** A dropped file moves scripts 51 → 50
while "all passed" never flinches. Run `node .playdreams/scripts/godot-import.mjs` after any merge that introduces
a new `class_name` (it exits 2 if any `class_name` is still unregistered), and treat an unchanged test total after adding tests as a failure signal.

`run-smoke.mjs` always passes `-ginclude_subdirs` with a `-gdir` selector, parses GUT's Totals block
and fails with `status:"no_tests"` when zero scripts or zero tests were collected.
With `--record-tests` a missing summary also fails. A full `res://tests/` run with that flag records
`collected:{scripts,tests,passing,failing}` under `tests` in `feature-verify.json`.
Compare the recorded `collected.scripts` against the previous run — that
number, not "All tests passed", is what makes a skipped file visible.

## No GUT in the project

`run-smoke.mjs` falls back to a plain headless boot of the main scene plus an error scan, and
reports `status:"boot_only"`, `mode:"boot_only"`, `full:false`. That is a real runtime gate over
the boot path and **nothing else** — no test, no screen walk, no state progression. Never report a
`boot_only` pass as a boot-smoke; install `addons/gut/` for the full gate.

## A slow suite: profile the CALLEE before shrinking the sample

**Shrinking the sample is the last move, not the first — it hides the cost instead of finding it.**
A slow seeded sweep or check scene is usually dominated by the code UNDER TEST, not by how many
cases you run. The recurring cause in Godot is the **`ResourceLoader` weak cache**: `load()`
returns a cached resource only while *something still holds a reference*. A helper that ends in a
bare `load()` whose result no caller retains re-parses the `.tres` **and its entire dependency
tree** on every single call. Measured: ~380ms per call collapsing to ~2.5ms once the test pinned
the resources — a sweep projected at 40+ minutes, from two static accessors, not from sample size.

The procedure:

1. **Time one call of the callee** before touching the test's parameters. If a single call is
   milliseconds-expensive, the sample size was never the problem.
2. **Pin the resources in the test** — hold each loaded resource in a member variable (or a
   `preload()`) for the lifetime of the section, so the weak cache actually caches.
3. **Scope the pin to the NEW sections and release it before any "must stay HEAD-identical"
   regression section.** A regression comparison has to run in an *unmodified* environment; a test
   that pins resources and then argues the environment is equivalent has weakened the very check
   it is running. Release, then compare.
4. Only after 1–3 should you reduce the sample — and say in the test why.

The same pin applies to any loop-heavy test that `load()`s per iteration, not just seeded sweeps.

## Common Assertions
- `assert_eq(a, b)` / `assert_ne(a, b)` - equals / not equals
- `assert_true(x)` / `assert_false(x)` - boolean checks
- `assert_null(x)` / `assert_not_null(x)` - null checks
- `assert_gt(a, b)` / `assert_lt(a, b)` - strict comparison
- `assert_gte(a, b)` / `assert_lte(a, b)` - inclusive comparison (NOT `assert_ge`/`assert_le`, which don't exist)
- `assert_between(x, a, b)` - range check
- `assert_almost_eq(a, b, epsilon)` - floating point
- `assert_has(array, value)` / `assert_does_not_have(array, value)` - containment

## Testing Signals
```gdscript
func test_signal_emitted():
	var obj = SomeClass.new()
	watch_signals(obj)
	obj.do_something()
	assert_signal_emitted(obj, "my_signal")
```

## Testing with Doubles (Mocks)
```gdscript
func test_with_mock():
	var mock = double(SomeClass).new()
	stub(mock, "get_value").to_return(42)
	assert_eq(mock.get_value(), 42)
```

## Test File Location
- Place tests in `res://tests/unit/` or `res://tests/integration/`
- Name files with `test_` prefix (e.g., `test_player.gd`)
- Name test functions with `test_` prefix

## AC tagging (makes "every AC has a test" machine-checkable)

The wrapper's rule — *every checkable acceptance criterion must have at least one test* — is prose an
LLM can claim it followed. Tag your tests and it becomes greppable: the harness can then **name the
uncovered ACs** instead of taking your word for it.

**The tag.** A comment carrying `AC: <story-key>/<n>` — on the `func` line, or on its own line inside
the test. The story key is the story file's basename (`docs/stories/1-2-player-health.md` →
`1-2-player-health`). Engine-agnostic: `#` in `.gd`, `//` in `.cs`/`.ts` — the same tag, same parser.

```gdscript
func test_health_clamps_at_zero() -> void:  # AC: 1-2-player-health/3
	var p := Player.new()
	p.take_damage(999)
	assert_eq(p.health, 0)

func test_death_fires_once() -> void:
	# AC: 1-2-player-health/4, 1-2-player-health/5   <- one test may cover several ACs
	...
```

- **Bare form** — `# AC: 3` is enough when the test FILE name carries the story key
  (`tests/unit/test_1-2-player-health.gd`). Otherwise use the full `<story-key>/<n>` form; a bare tag
  in a file the checker can't attribute is counted permissively (it won't create a false "uncovered",
  but it also proves nothing).
- **Non-testable ACs** — write the AC itself as `N/A — <why>` in the story doc, or leave it
  un-numbered. The checker ignores both; do NOT tag a hollow test to silence it.

**Check it:** `node .playdreams/scripts/ac-coverage.mjs [--stories <dir>] [--tests <dir>] [--json]` —
prints each story's uncovered ACs (exit 1 if any). Defaults to `docs/stories/` + `docs/features/` and
`<gameDir>/tests/`.

**ADVISORY, and honest about it.** The checker is a review finding and a `/reconcile` line — never a
Stop-hook block (AC prose is fuzzy; a false block would trap the turn). It proves an AC **has a named
test**; it never proves the test **asserts** that AC — *coverage is not correctness*, and a mis-tagged
hollow test reads as covered. Judging whether the test actually tests the AC stays with the review's
Acceptance Auditor.

## When to Write Tests

**Always test:** Math/calculations, state machines, save/load, inventory/resource management
**Consider testing:** AI behavior, spawning logic, collision handlers, input processing
**Skip testing:** Pure visuals, audio playback, UI layout, scene composition

## Best Practices

1. **One assertion per test when practical** - Makes failures easier to diagnose
2. **Descriptive test names** - `test_player_takes_damage_reduces_health` not `test1`
3. **Test edge cases** - Zero, negative, max values
4. **Isolate tests** - Each test should be independent

## Error tracking (the zero-tolerance gate)

GUT tracks engine/script errors and **auto-fails a test on any unhandled one** at test end — runtime
`SCRIPT ERROR`s (nil access, type errors, failed operators) and `push_error` are caught with no manual
hook. Assert cleanliness explicitly, or suppress an *expected* error by asserting it:
- `assert_push_error_count(0)` / `assert_engine_error_count(0)` — fail if any occurred.
- `assert_push_error("text")` — assert one was emitted (marks it *handled* so it won't fail the test).
- `assert_no_new_orphans()` — leaked-node secondary signal (`Node.get_orphan_node_ids()`).

## Boot-and-soak smoke gate ("test like a user")

Beyond unit tests, the **runtime verification gate** for a visible feature is a boot-and-soak smoke test:
load the **real** main scene, seed **representative** state, **navigate the real screens via the router**
(synthesized input does NOT propagate under `--headless` — call router/autoload methods directly), and
**soak** so `_process`-driven first-time triggers fire — failing on any runtime error. This catches the
class of bug a teleport-to-screen + screenshot misses. Use the **`boot-smoke`** skill (scaffold + doctrine)
and run it via **`node .playdreams/scripts/run-smoke.mjs`** — which runs the GUT test headless AND scans
output for `SCRIPT ERROR:` / `ERROR:` / `USER ERROR:`, because `godot --headless` exits 0 even when a
runtime error prints (godotengine/godot#85062).

## Observable-property tests (feature contracts)

A feature contract's `gut` check (`<file>.gd::test_<name>`, run by `feature-checks.mjs` through the
GUT runner) must test what the owner SEES, on the real flow — not a helper in isolation:

- **Instantiate the real scene through the real flow.** Load the entry scene the player reaches
  (e.g. Victory, then let it transition into the streak screen), seed state through the project's
  own debug seeder; never construct the node by hand.
- **Step frames and sample per frame.** `await wait_process_frames(1)` in a loop and record the property the
  clause is about: a node's `scale`, the count of visible particle/petal nodes, the final sheet
  frame index, the order in which reveal follows mark.
- **One assertion per clause, clause ID in the message.** A failure must name the owner rule it
  breaks.

```gdscript
func test_the_lily_never_scales() -> void:
	var flow := await _enter_from_victory()            # real scene, real transition
	var lily: Node2D = flow.get_node("%Lily")
	var scales: Array[Vector2] = []
	for _i in 90:
		await wait_process_frames(1)
		scales.append(lily.scale)
	assert_true(scales.all(func(s: Vector2) -> bool: return s.is_equal_approx(Vector2.ONE)),
		"B16.1: lily scale must be 1.0 on every frame (saw %s)" % [scales])
```

Pixel/timing behaviour of the integrated screen is the `scenario`/`timing` check's job
(`_feature-contracts.md`); the game marks beats with `Screenshot.feature_event("bloom_start")`.

## Touch/input matrix (projects with android/ios targets)

When `scope-state.targets` includes `android` or `ios`, the boot-and-soak screen walk gets a **touch
replay** using the shipped helper `.playdreams/code-templates/TouchInputHelper.gd` (copy it into the
game's `tests/` — headless-safe: it delivers events directly to `_gui_input`/`_input`, since
synthesized input doesn't propagate under `--headless`). The bug class it catches is **touch
double-fire**: with `emulate_mouse_from_touch` (default on), one physical tap arrives as an
`InputEventScreenTouch` AND an emulated `InputEventMouseButton` — a handler reacting to both fires
twice, and desktop testing never sees it. For each primary interactive control on the walked screens:

```gdscript
var counter := {"n": 0}
button.pressed.connect(func(): counter.n += 1)
TouchInputHelper.tap_with_mouse_emulation(button, button.get_global_rect().get_center())
assert_eq(counter.n, 1, "one physical tap fires exactly once")
```

Swipes/sliders: `TouchInputHelper.drag_path(node, from, to)`. Skipped entirely when no mobile target
is declared — no new ceremony for web-only projects. (Web analog: `run-web-smoke.mjs` runs a real
Playwright `hasTouch` tap pass under the same targets gate; expose a numeric `input.taps` in the
`renderGameToText` snapshot to make its double-fire check assertable.)

## Perf probe (advisory — B2)

Add a perf sampler to the boot-and-soak test to make regressions visible pre-ship. During the soak,
sample `Performance.get_monitor()` each frame and write the aggregate to
`.playdreams/var/state/perf-report.json` (the file `perf-verdict.mjs` judges against
`config.json.perfBudget` — advisory, opt-in gating only):

```gdscript
var frame_ms: Array[float] = []
func _sample_perf() -> void:
	frame_ms.append(Performance.get_monitor(Performance.TIME_PROCESS) * 1000.0)

func _write_perf_report() -> void:
	frame_ms.sort()
	var p95: float = frame_ms[int(frame_ms.size() * 0.95)] if frame_ms.size() > 0 else 0.0
	var report := {
		"source": "gut-perf-probe",
		"fps": Performance.get_monitor(Performance.TIME_FPS),
		"frameMsP95": p95,
		"drawCalls": Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME),
		"physicsMs": Performance.get_monitor(Performance.TIME_PHYSICS_PROCESS) * 1000.0,
		"memoryMb": Performance.get_monitor(Performance.MEMORY_STATIC) / 1048576.0,
	}
	var f := FileAccess.open("res://.playdreams/var/state/perf-report.json", FileAccess.WRITE)
	if f:
		f.store_string(JSON.stringify(report, "  ") + "
")
```

Call `_sample_perf()` from the soak loop, `_write_perf_report()` in `after_all()`. Judge with
`node .playdreams/scripts/perf-verdict.mjs [--profile 2d|3d] [--mobile]` — breaches are ADVISORY
findings (perf honesty rules apply: fix with profiling evidence, never by lowering a design
constant). Note: headless numbers approximate — treat as regression signal, not a device benchmark;
under `config.gameDir` layouts adjust the report path to the repo root.

## Gotchas (GUT 9.6 on Godot 4.6)

Use a GUT release matching your Godot minor: GUT 9.6 for 4.6, GUT 9.7+ for 4.7+.

- **`--import` before the first GUT run on a fresh project.** New `class_name` scripts (including GUT's
  own `GutTest`) are not discoverable until an import pass runs, so the first headless run fails with
  "Could not find type X" parse errors. Run `node .playdreams/scripts/godot-import.mjs` once first (the sanctioned headless
  import: GODOT_BIN from the env layers, never `.env` in the shell; own time limit), or `preload()` the
  class in the test. (`run-smoke.mjs` runs the same warmup automatically before every GUT run and stops
  `import_unverifiable`, exit 2, if the import is incomplete.)
- **Lambdas capture by value.** An inline lambda used to capture a signal leaves the outer variable
  unmutated, so the assertion sees the unchanged value. Use a named `_on_X` handler that writes to a
  member-var accumulator for signal assertions.
- **No `assert_ge` / `assert_le`** — the inclusive forms are `assert_gte` / `assert_lte` (see above).
- **Arrays read back from JSON hold floats.** `assert_eq([37.0, 16.0], [37, 16])` fails; compare
  against float literals or convert the elements first.
- **A missing key on a `const` Dictionary fails the whole file at parse time**, not one assertion —
  see coding-standards.md § Engine gotchas.

## Plan checks

For a plan with GDScript in it (`/write-plan`):

- **`gut-assert-arity`** (`plan-lint.mjs`) — a GUT `assert_*` call in a `gdscript`/`gd` block with an
  argument count GUT 9.6 rejects at parse time (`assert_eq_deep` takes 2, not 3).
- An Interface Contracts heading names the class and its base: `### ScoreCounter (class_name ScoreCounter, extends Node2D)`.
- Nodes collected from `child_entered_tree` may free themselves across an `await`; check
  `is_instance_valid` before touching them. (I230)

## Headless-check gotchas (the check passed on the wrong thing)

These are check-AUTHORING traps: the check runs green while proving nothing. Most are not cleanly
lintable; the two that are have lints named below.

- **Synthesized input needs the right delivery.** `Input.parse_input_event(ev)` delivers NOTHING
  under `--headless` (no OS input pump), so a check built on it asserts on an event that never
  arrived. `Viewport.push_input(ev)` works, but a GUI click needs `in_local_coords` **true** (the
  SECOND argument) — the default `false` places the event in global coords and misses the control. A
  single-argument `push_input(ev)` mis-positions silently. Prefer calling `_gui_input`/`_input`
  directly (see the touch matrix above). Lint: `node .playdreams/scripts/push-input-lint.mjs <tests/**/*.gd>`.
- **A typing `Label` changes its line count mid-reveal.** Godot 4 `Label` defaults to
  `VC_CHARS_BEFORE_SHAPING`, so a typewriter `visible_ratio` animation changes `get_line_count()`
  while it types — any layout reading a typing label's height measures a transient. Measure height
  only AFTER the reveal completes, or set `visible_characters_behavior = TextServer.VC_GLYPHS_AFTER_SHAPING`.
- **`await tween.finished` leaves the Tween reporting `is_valid()`.** Code resumed after
  `await tween.finished` runs while the stored `Tween` ref still reports `is_valid()`, so an "is a
  fade in flight?" check against that ref reads true forever. Null the stored ref in the same resume,
  or check the finished state — never `is_valid()` as an "in flight" proxy.
- **A standalone `godot -s check.gd` scene-mode check needs `--import` first.** A new `class_name`
  (including GUT's `GutTest`) is undiscoverable until an import pass runs, so a skeleton-first red is a
  LOAD failure, not the assertion failure the two-step red requires. Run
  `node .playdreams/scripts/godot-import.mjs` once first — or route the check through `run-smoke.mjs`, which does the warmup import automatically.
- **Emit ONE canonical verdict line; gates grep that, never the log tail.** Every standalone check
  scene prints exactly `CHECK-VERDICT: PASS` or `CHECK-VERDICT: FAIL`; a gate reads that line
  (`node .playdreams/scripts/check-verdict.mjs grep <log>` — ABSENCE is a failure, not a silent OK).
  Diffing the last log line instead flags headless Godot's intermittent exit-time "N resources still
  in use" leak lines as failures. Lint a scene that prints no verdict line:
  `node .playdreams/scripts/check-verdict.mjs lint <tests/**/*.gd>`.

## For More Details

Use Context7 to query GUT documentation:
```
libraryId: /websites/gut_readthedocs_io_en
```
