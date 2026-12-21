---
name: perf-gate
description: Headless CPU/logic/memory performance-regression gate for a Godot project — run-perf.mjs boots the main scene, samples Performance monitors over N frames, and fails on any budget breach. A REGRESSION PROXY, not absolute web/GPU perf. Use on request or after performance-relevant changes (per-frame logic, spawning loops) — not part of the routine per-feature gate.
---
<!-- GENERATED from .playdreams/engines/godot/skills/perf-gate/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Godot headless performance gate — a regression proxy

`boot-smoke` proves the game **runs** without errors; `capture-screenshot` proves a screen **looks**
right. Neither proves a change did not **regress CPU/logic/memory cost**. This is that gate.

## Scope — what it does and does NOT measure

Godot `--headless` uses a **dummy renderer**, so frame/GPU **render time is meaningless and is NOT
measured**. The probe samples only monitors that are real headless:

| Metric | Monitor | Meaning |
|--------|---------|---------|
| `processMsAvg` / `processMsP95` | `TIME_PROCESS` | per-frame `_process` CPU time (ms) |
| `physicsMsAvg` / `physicsMsP95` | `TIME_PHYSICS_PROCESS` | per-tick physics CPU time (ms) |
| `peakStaticMemMB` | `MEMORY_STATIC` | peak static allocation (MB) |
| `maxNodeCount` | `OBJECT_NODE_COUNT` | peak live nodes |
| `maxOrphanNodes` | `OBJECT_ORPHAN_NODE_COUNT` | peak orphaned nodes (leak proxy) |

This is a **regression proxy**: calibrate budgets per project from a clean baseline run, then catch a
later change that pushes cost over that baseline. It is **NOT** an absolute web-performance verdict —
real web/GPU frame time needs a windowed/web capture run (a documented future hook, not built).

## THE GATE

> **A perf-sensitive change is NOT verified until `run-perf.mjs` exits 0** against the project's
> `.playdreams/config.json` `perf` budgets. Every budget is an upper bound; a breach fails (exit 1).
> **A project with no `perf` block exits 2 (`unverifiable`), not 0** — the run measured samples but
> asserted no budget, so nothing was proven either way. Author budgets before relying on this gate.
> Never "pass" the gate by lowering a design cap (spawn count, unit limit) instead of optimizing.

## Run it

```bash
# Boots the project's main_scene, samples N frames (default 180), writes perf-metrics.json, evaluates.
node .playdreams/scripts/run-perf.mjs <projectDir> [frames]
# Starts at one screen instead of the main scene (a res:// path to a .tscn/.scn; anything else exits 1).
node .playdreams/scripts/run-perf.mjs <projectDir> [frames] --scene res://scenes/shop.tscn
# -> JSON: {"status":"ran","ok":true,"scene":null,"metrics":{...},"perSecond":{...},
#           "budgetSource":"global","verdict":{...},"breaches":[]}
#    exit 0 = pass.  exit 1 = fail (a breach, or the probe ran and produced nothing usable).
#    exit 2 = unverifiable (no `perf` block asserted, or no Godot on this box) — never a pass.
```

The runner mirrors `run-smoke.mjs`: the shared import warmup first (`lib/godot-import.mjs` — own 600 s
budget via `--import-timeout-ms`; an incomplete import is `unverifiable`, exit 2), so `class_name` scripts
resolve when the main scene loads, then the probe via `godot --headless --path <project> --script
.playdreams/scripts/godot/perf_probe.gd -- <probe args>` — the probe's own args sit after `--`, so the
engine never reads them. The probe switches to the scene with `change_scene_to_packed` and samples only
once it is `current_scene`. The probe needs nothing installed in the target project. Set
`GODOT_BIN` (the single `.env`) or it falls back to `godot` on PATH; a missing binary reports
`godot_missing`, never a false fail.

## Budgets — `.playdreams/config.json` `perf`

```json
"perf": { "processMsAvg": 16, "physicsMsAvg": 200, "peakStaticMemMB": 256, "maxNodeCount": 5000, "maxOrphanNodes": 0 }
```

Every key is **optional**: a `null`/absent budget is **not asserted** (no breach). A present budget must
be a finite number `>= 0` or `null` — anything else (`"disabled"`, `"16"`, `-1`) rejects the config:
`bad_config`, `unverifiable` (exit 2), naming the key, and Godot is never started. A budgeted metric the
probe did **not** produce is a breach (`metric_missing`) — the gate never silently passes an unmeasured
budget. A project with **no `perf` block at all** asserts zero budgets — `run-perf.mjs` reports
`unverifiable` (exit 2), not a pass. Shipped values are generous ceilings; tighten them to a project's
clean baseline so a real regression trips.

**Per-screen budgets** go under `perf.screens`, keyed by the exact `--scene` path:

```json
"perf": { "maxNodeCount": 5000, "screens": { "res://scenes/shop.tscn": { "maxNodeCount": 9000, "processMsAvg": null } } }
```

Merge rule: with `--scene X` and a `screens["X"]` entry, the run uses the globals overridden key by key
by that entry — a key it sets replaces the global, a key set to `null` is not asserted on that screen, a
key it omits keeps the global (`budgetSource: "screen"`). No entry, or no `--scene`, uses the globals
(`budgetSource: "global"`). Repeated slashes are normalised (`res://a//b.tscn` is `res://a/b.tscn`, in
`--scene` and in `screens` keys); a `.` or `..` segment is rejected (exit 1). A `screens` key that
matches `--scene` only when case is ignored is **refused** (`bad_config`, exit 2), never a silent fall
back to the globals. Screen budget values pass the same type check as the globals.

## Output — summaries plus per-second rows

`metrics` keeps the summary fields above. The probe also aggregates by **absolute elapsed second**
since the scene became current (max and mean process/physics ms, peak static MB, node and orphan
counts, frame count); the runner reports them as `perSecond`: one list per monitor of
`{from, to, value}` runs (identical consecutive seconds collapse into one run, never across a gap),
plus `skippedSeconds` (seconds with no frame — a stall) and `partialSeconds` (the second the run
ended inside; a run under 1 s is one partial row). `ok` in the result is the final verdict's pass.

## Anti-gaming — the perf-fix honesty rules

A perf gate is gamed by **lowering a design constant** (cut the spawn cap from 200 to 50) instead of
optimizing — the budget passes, the game is worse. Two defenses:

1. **Profiling evidence required.** A perf-fix is accepted only with per-subsystem timing showing what
   got cheaper (see the *Perf honesty* bullet in `_dev-story-harness-wrapper.md`). A named-suspect guess
   is not evidence.

2. **Config-cap test pattern.** A design cap that a perf budget depends on must be **loaded from config**
   and **asserted in a GUT test**, so silently editing the cap to pass the gate trips a RED test:

```gdscript
extends GutTest
# Locks a design cap to its config value. If someone lowers MAX_SPAWN to slip under a perf budget
# instead of optimizing, THIS test goes red — the gate cannot be gamed by editing the constant.

func test_spawn_cap_matches_locked_design_value() -> void:
	# GameConfig.MAX_SPAWN must come from config (an exported field / ConfigFile / a const the GDD locks),
	# NOT a magic number edited to dodge the budget. The expected value is the locked design target.
	const LOCKED_MAX_SPAWN := 200          # the value docs/features/*.md locks; change needs a design change.
	assert_eq(GameConfig.MAX_SPAWN, LOCKED_MAX_SPAWN,
		"MAX_SPAWN drifted from its locked design value — optimize, do not lower the cap to pass perf.")
```

The same shape applies to any budget-coupled cap (unit count, particle count, board size).

## Statuses

- `ran` — probe completed; read `ok` + `breaches`. `ok` follows the final verdict, so zero budgets
  asserted is `ok:false` (unverifiable, see below).
- `runtime_errors` — the run's output carries a script/runtime error (run-smoke's boot-error scan:
  `SCRIPT ERROR:`, `ERROR:`, `USER ERROR:`, null-instance faults). A **fail** (exit 1): the screen is
  broken, so its numbers are not a clean measurement. `errors` lists the lines.
- `bad_config` — a budget value is not a finite number `>= 0` or `null`, or a `screens` key differs
  from `--scene` only by case. `unverifiable` (exit 2); Godot is never started.
- `no_metrics` — the probe wrote no `perf-metrics.json`: boot failed (parse error, missing main scene,
  crash). Check `output`; this is a real failure, never a pass.
- `bad_metrics` — `perf-metrics.json` was unparseable.
- `scene_load_failed` — the `--scene` would not load (missing or not a scene). `unverifiable` (exit 2):
  that screen was never measured; fix the path, never read it as a pass.
- `stale_metrics` — `perf-metrics.json` does not carry this run's id (the runner hands the probe a
  fresh `--run-id` and the probe echoes it): a leftover from an earlier run, e.g. the probe crashed
  before writing. `unverifiable` (exit 2), never a pass.
- `timeout` — the probe did not finish (likely a hang in the booted scene).
- `godot_missing` — Godot not on PATH / `GODOT_BIN` unset. `unverifiable` (exit 2) — no Godot means no
  budget was tested, which is neither a pass nor a regression.

## Exit codes

`run-perf.mjs` reports through the shared verdict contract (`verdict.mjs`): `pass` (exit 0), `fail`
(exit 1), or `unverifiable` (exit 2). `unverifiable` rather than a pass means nothing was proven: the
project has **no `perf` block** in `.playdreams/config.json` (zero budgets asserted), a **budget value
is malformed** (`bad_config`), this box has **no Godot toolchain** (`godot_missing`), the **`--scene`
would not load** (`scene_load_failed`), or the metrics file is **not this run's** (`stale_metrics`).
Either way, treat the
gate as not-yet-verified — author budgets or fix the toolchain — never read exit 2 as green.

## When to run

After any change to spawn logic, per-frame work, allocation-heavy systems, node-count-heavy scenes, or
anything the GDD flags as performance-sensitive. Optional in the prototype lane; recommended before
shipping a production feature with a stated perf budget. It complements, never replaces, `boot-smoke`.
