---
description: Verify a Godot engine version in this project (import, boot smoke, GUT), then promote it.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name upgrade-engine`

**The user decides.** Run it only when the user typed this command or said yes to the move; otherwise ask first. Suggest a commit before it.

Run `node "$CLAUDE_PROJECT_DIR/.playdreams/scripts/upgrade-engine.mjs" {{args}}` and relay its output to the user verbatim, then confirm each manual-checklist item is done. Afterwards ask the user to play the game and check it. To compare tests or Android builds with the old version, see `.playdreams/procedures/upgrade-engine.md`.

- **No argument** → target the version of the current `.env` `GODOT_BIN` (`godot --version`).
- **`4.8`** (any `major.minor` ≥ the 4.6 floor) → target that version explicitly.
- **`4.8 --report`** → reads files only, starts no Godot and changes nothing: native plugins to check, places that name the Godot version, git-ignored files missing in a worktree, and what changed in Godot. Offer it before a move. Tell the user in a few plain sentences what matters for this game, checking the list of changes against its code.
- **`4.7 --downgrade`** → a version below the project's pins; refused without the flag.
- **`--fix-record`** → the game's files and `GODOT_BIN` agree and only the harness's record names another version (an older harness changed it by itself): corrects the record, no checks, no game file changed. Ask first.

It first prints the project folder, the game folder and the Godot it uses. Started in another project or Git worktree than the session's, it stops, changes nothing and prints a command for each: ask the user which one, then run that command (`--project <folder>`).

It needs `.env` `GODOT_BIN` pointed at a build of the target version first (it refuses otherwise; `node .playdreams/scripts/set-godot-bin.mjs "<path>"` sets it). It verifies FIRST — import, boot smoke, then GUT (skipped without a `tests/` + `addons/gut/` suite) — and only on a full pass updates the per-project pins + `project.godot` `config/features` (all or none) and records `.playdreams/var/state/engine-verified.json`, which clears the "untested" label for this project only. A failure writes nothing and names the failing check. Failing tests are listed by name: show them and ask; only when the user accepts every one as already known, rerun with the printed `--accept-failing "<test>"` flags. Never accept one yourself. The accepted names are recorded with the verification. It never edits harness files, and does **not** install binaries or templates.

`/upgrade-engine <older> --downgrade` is the only way to lower the version. Nothing else moves an existing game's version, up or down: a session start only says that this computer has another Godot (`engine-version-sync`).

Engine version is **per-project**: any version ≥ 4.6 is accepted; there is no default version, it comes from `GODOT_BIN` (see `.playdreams/engines/godot/VERSION.md`).
