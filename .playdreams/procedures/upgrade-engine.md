# Procedure — upgrade a project's Godot engine version

**Principle:** a game's Godot version is the user's decision. It never changes by itself, also not
when the Godot on this computer changes. The version is **per-project**: any version ≥ 4.6 is
accepted; there is no default version, a new project takes the one of `GODOT_BIN` — see
`../engines/godot/VERSION.md`.

## When this computer has another Godot than the game

At session start the `engine-version-sync` check compares `godot --version` with the game's version
(`Game/project.godot` `config/features`). It changes nothing in the project. When major.minor differs
it says so once per pair of versions, on screen and to you, and `/game-status` keeps showing it.
**Ask the user; never decide.** The two choices:

- **Stay:** ask the user for the path of a program of the game's version, run
  `node .playdreams/scripts/set-godot-bin.mjs "<path>"`, then restart Claude Code.
- **Move:** `/upgrade-engine <version>` (below), then play the game and check it.

**A wrong record.** Older harness versions changed the version by themselves. When the game's
`project.godot` and `GODOT_BIN` agree but scope-state or `config.json` names another version, the
session says so once. After the user's yes, `/upgrade-engine --fix-record` corrects the record: no
checks, no game file changed, and nothing is marked as verified.

**Setting `GODOT_BIN`.** `node .playdreams/scripts/set-godot-bin.mjs "<path>"` changes only that
line of `.env` and prints no other. It refuses a path that does not exist or is not Godot. The `.env`
guard allows it. A wrong `GODOT_BIN` (missing file, name pasted twice) is named with its value.

A patch difference (4.8.0 to 4.8.1) is silent. An OS-vs-`.env` `GODOT_BIN` disagreement is still named,
and so are missing export templates when the versions agree.

`godot-editor.mjs open` warns before the editor opens a game of another version, because saving there
can convert files. The exports warn about it and build.

## Moving to a new version

1. Install the new Godot editor **binary** and its **export templates** (web/Android as your targets
   need). Templates must match the exact build — Godot loads only the `<full>.stable` dir (e.g.
   `4.7.stable`).
2. Point `.env` `GODOT_BIN` at the new binary (`set-godot-bin.mjs`, above). On Windows also `setx GODOT_BIN "<path>"` so the bundled
   MCP (which reads **only** the OS env, never `.env`) sees it.
3. **Restart Claude Code** (the MCP reloads `GODOT_BIN` only on restart).
4. See what to look at first: `/upgrade-engine <version> --report`. It needs no new Godot yet.
5. Commit, then run `/upgrade-engine`.

## `/upgrade-engine [version]` (verify, then promote)

Use it to verify a version in THIS project — a version newer than the harness has tested shows
"(untested)" until it passes — or for a deliberate per-project switch:

- `/upgrade-engine` — target the version of `.env` `GODOT_BIN`.
- `/upgrade-engine 4.8` — target 4.8 explicitly.
- `/upgrade-engine 4.8 --report` — reads files only: native plugins, places that name the version,
  git-ignored files a worktree lacks, and what changed in Godot. It is information, never a stop.
- `/upgrade-engine 4.7 --downgrade` — a version below any per-project pin; refused without the flag.
- `--accept-failing "<file>::<test>"` (repeatable) — a failing test the user already knows. A failed
  suite lists its failing tests and prints this command. Every failing test must be accepted by name,
  and engine error lines in the same run need `--accept-errors`. Only the user accepts. The names are
  kept in `engine-verified.json`. A crash, a timeout or an engine warning cannot be accepted.

**In a Git worktree.** The command prints the project folder, the game folder and the Godot it uses. When
it was started in another project or worktree than the one the Claude session was opened in, it stops,
changes nothing and prints the command for each. `--project <folder>` chooses one.

First point `.env` `GODOT_BIN` at a build of that version: the command refuses when the active binary
is another version, and refuses any version below the floor (4.6). It verifies FIRST, against the
target binary (passed to every check): **import, boot smoke, then GUT** (GUT is skipped when the project has no suite,
`tests/` + `addons/gut/`). The first failing check stops the run, nothing is written and the version
stays untested. A check that hit a time limit "did not finish": that says nothing about the game. An
import that Godot finished before it crashed while closing passes, with a warning. Only on a full pass does it reconcile the per-project pins — all four or none — and
record `.playdreams/var/state/engine-verified.json`, which clears the "untested" label for this project
only. It prints the manual steps (binary + templates + restart) it cannot do itself, and after a pass a
short list for the user to check by hand: saves, purchases, a way back, playing on a phone.

It **never edits harness files** (the validator's `validation-rules.json` stays stock).
`/upgrade-engine <older> --downgrade` is the **only way to lower** a project's version: the
command compares the target against the HIGHEST pin and refuses without the flag. The pins are
the project's own: `project.godot` `config/features` and a resolved `scope-state.json` record.
`config.json` and `engine-maps/godot.json` are mirrors (install's seed, the shipped default) that
follow the pins when the command runs. Update the MCP fallback default (`_deps/godot/config.ts`
`GODOT_VERSION`) by hand only when retiring an old version; it needs an MCP restart regardless.

## Comparing with the old version

Both commands only read files that exist already. A difference is information for the user, never a stop.

- **Two Android builds:** `node .playdreams/scripts/compare-android.mjs <old> <new>` (two APKs or two AABs) names
  what differs in size, permissions, Android versions, native libraries and Godot plugins. Keep the last
  build of the old version for it.
- **Two test results:** save one with each version, `node .playdreams/scripts/run-smoke.mjs --record-tests >
  old.json`, the old version in a worktree of its own. `node .playdreams/scripts/compare-test-runs.mjs
  old.json new.json` lists only what is new: failures, known failures with another message, tests that no
  longer run, and engine errors. The run with the old version is the user's choice: ask first.

## What is intentionally NOT auto-changed

- Prose docs (`CLAUDE.md`, `README.md`, GDD) — no behavioural effect; the project owns them.
- **Version-stamped provenance** in `coding-standards.md` ("verified in 4.6.2", `godot#NNNNN`) — these
  record where behaviour was *observed*; bumping them fabricates unverified claims.
- `_deps/godot/config.ts` `GODOT_VERSION` (MCP fallback default) — restart-gated; left to the explicit
  command / a human.

## Toggle

`HARNESS_ENGINE_AUTORECONCILE=false` as an OS variable turns the session-start check off (the
`/upgrade-engine` command still works).
