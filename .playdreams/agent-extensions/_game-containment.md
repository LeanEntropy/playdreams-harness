<!-- on-demand: the game-directory self-containment rule in full — the two directions, the recorded
gameDirMode, the write-time gate, the move test, and the migration for a project already in the
wrong shape. Read before changing where a game lives, before onboarding an existing game, when the
containment gate blocks a write, or when `game-dir-doctor.mjs` reports a project not portable. The
one-line rule lives in the doctrine's On-demand doctrine section; everything below is the detail. -->
# Game containment — the game directory stands on its own

**The rule, stated as its own acceptance test:** copy `config.gameDir` alone to another location,
with no harness present, and it still compiles and runs.

**Two directions, both binding:**
- **OUT** — nothing the game needs to build or run may live outside its directory.
- **IN** — no harness file may live inside it. Removing the harness must not break the game, and the
  game must not carry harness state to its new home.

**The NAME is a preference, not the rule.** `Game/` is preferred for **Godot and Unity** (a
non-preferred name is an advisory warn, never a block); **web may use any name**, so a prototypes
workspace's `prototypes/<id>/` is correct as-is — each prototype is its own self-contained game.

**Godot and Unity are treated IDENTICALLY** — same rule, same validation, same gate, same migration.
No engine gets a carve-out from the RULE; only the NAME varies. In particular, never let an engine's
own strictness stand in for a harness guarantee: Unity aborts without `Assets/` and refuses outside
paths, so the ENGINE enforced what the harness didn't, while Godot runs from any root and nothing
caught it. The harness rule must hold on its own.

## `config.gameDirMode` — the choice is RECORDED, never defaulted

`gameDir: "."` used to mean two things at once — "this repo IS the game, deliberately" and "nobody
ever set this" — which is how a new project's `project.godot` landed at the repo root with nothing
catching it. Three deliberate values:

| Mode | Meaning |
|------|---------|
| `subdir` | the game lives under `gameDir` (new games) |
| `repo-root` | an existing game onboarded at the repo root |
| `prototypes-workspace` | a web workspace of many `prototypes/<id>/`, each its own game root |

Absent = *unset*, which is **not permission**. Set it with `game-dir.mjs --set <dir> [--mode <m>]`.

**`repo-root` is GRANDFATHERED and cannot be portable.** A game rooted at `.` contains `.playdreams/`,
so it can never be lifted out on its own. Onboarded existing games keep working and are never
blocked, but the doctor reports them `not-portable` with the remedy — that is honest, not a bug.
In this mode the gate allows the files other tools and people keep at a root (`AGENTS.md`, `CLAUDE.md`,
`.mcp.json`, and a nested `AGENTS.md`/`CLAUDE.md`); it still blocks escaping references and harness state nested below
the root (`.playdreams/`, `_bmad/`, or a `harness-dev` folder under a game folder).
`/new-game` can never create this shape.

## Four places must agree: readers, writer, validator, gate

The defect shipped twice because a fix covered only one of the four. The 2026-06-06 pass made ~21
scripts gameDir-AWARE (the **readers**) and stopped there: the **writer** still stranded game-facing
files at the repo root, and the **validator** still accepted any value at all. Treat all four as the
checklist for any change in this area.

- **Readers** — the runners (`run-smoke`/`run-capture`/`export-*`/`preflight`/`arch-lint`) and the
  ownership classifier resolve `config.gameDir` themselves; you never pass it. Unity's legacy
  `unityProjectDir` still resolves. Read it with `node .playdreams/scripts/game-dir.mjs --get`.
- **Writer** — every scaffolder places the project INSIDE the game dir: `apply-template.mjs` clones
  through `resolveGameRoot` (and refuses when the game dir is unsettled), `prototype-registry.mjs new`
  scaffolds into `prototypes/<id>/`. `install-into.mjs` ships game-facing seeds (the Godot capture
  autoload) before `/new-game` records the game dir, so `game-dir.mjs --set` **re-homes** them with
  `git mv` when the game dir changes.
- **Validator** — `game-dir.mjs --set` REFUSES a value that cannot hold the game (`../..`, an absolute
  or drive path, `.playdreams`, `.claude`, `docs`, `node_modules`) and WARNS when the value would
  disagree with the tree (a marker already elsewhere), when `repo-root` is chosen, or on a
  non-preferred name. What it cannot know at set time — escaping references, and whether the game
  actually boots standalone — is left to the gate and the doctor rather than faked here.
- **Gate** — below.

`template-placement.test.mjs` asserts the writer's contract for **every** engine: the marker and every
game-facing seed land under the configured game dir, and a root-placed marker is a hard failure. That
is the test whose absence let this ship twice.

## The write-time gate

The `game-containment-gate` PreToolUse core blocks three decidable events:

1. **OUT** — a write into the game tree whose CONTENT carries a reference resolving outside it.
2. **IN** — a harness artifact (`.playdreams/`, `.claude/`, `CLAUDE.md`, …) written inside it.
3. A marker that would root the game at a repo root holding the harness.

An escape is decided by **RESOLVING** the reference, not by matching a pattern, and only real
reference syntax is a candidate. So all of these pass: `res://`, `user://`, `Assets/`, `Packages/`, a
bare npm specifier, a URL, a web `/served-root` path, and a `../` that lands back inside the tree. A
`../` in a comment is never even extracted. Per-engine reference forms (Godot `preload`/`ext_resource`/
export presets; Unity `.asmdef`/`.csproj`/ProjectSettings; web imports/tsconfig/vite/`file:` deps)
live in `.playdreams/scripts/game-containment.mjs`, which the gate and the doctor share so their
verdicts cannot diverge.

Fails open on everything unresolvable: unknown engine, unreadable config, a path outside the project,
an unrecorded game dir, and the `{"gameContainment":{"enabled":false}}` escape hatch.

## Prove it, don't assert it

`node .playdreams/scripts/game-dir-doctor.mjs`

- **(default) scan** — the whole tree: escaping references, harness files inside, name advisory.
  Static, no engine needed.
- **`--prove`** — THE MOVE TEST, and the real proof: copies the game dir to a temp location with no
  harness near it and runs the engine against the copy. **Godot imports AND boots** headless — the
  boot is the part that matters, because `--import` alone never loads the main scene and so never
  resolves an `ext_resource` path; web runs `npm install && npm run build`. Godot logs resource
  failures to stderr and still exits 0, so the OUTPUT is inspected, not just the exit code.
- **`--fix [--to Game]`** — relocates a non-portable game with `git mv` (never a plain rename: a plain
  move drops the index entry — harness insight #113), verifies every previously-tracked file is
  tracked at its new path, re-detects the engine, **RUNS the moved entrypoint** (relative-path
  breakage is invisible to text search — insight #114), and re-runs the move test on the result.
  Harness infrastructure stays put; the move list comes from the real `template-manifest.json`.
  Dry-run by default; `--fix` is the only thing that moves a byte. Anything it cannot run is reported
  **SKIPPED**, never as a pass.

## Known gap

The Godot capture autoload writes to `res://screenshots/`, so harness review artifacts land inside
the game tree (`companion-gallery.mjs` follows them there by design). That is a direction-IN
violation the harness itself creates. Fixing it means giving the autoload an output directory and
pointing `run-capture` at the repo-root `screenshots/` — it touches the visual gate, so it is a
deliberate, scoped change, not a drive-by.
