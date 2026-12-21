---
description: Verify a Godot engine version in this project (import, boot smoke, GUT), then promote it.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name upgrade-engine`

Run `node "$CLAUDE_PROJECT_DIR/.playdreams/scripts/upgrade-engine.mjs" {{args}}` and relay its output to the user verbatim, then confirm each manual-checklist item is done.

- **No argument** → target the version of the current `.env` `GODOT_BIN` (`godot --version`).
- **`4.8`** (any `major.minor` ≥ the 4.6 floor) → target that version explicitly.
- **`4.7 --downgrade`** → a version below the project's pins; refused without the flag.

It needs `.env` `GODOT_BIN` pointed at a build of the target version first (it refuses otherwise). It verifies FIRST — import, boot smoke, then GUT (skipped without a `tests/` + `addons/gut/` suite) — and only on a full pass updates the per-project pins + `project.godot` `config/features` (all or none) and records `.playdreams/var/state/engine-verified.json`, which clears the "untested" label for this project only. A failure writes nothing and names the failing check. It never edits harness files, and does **not** install binaries or templates.

`/upgrade-engine <older> --downgrade` is the only way to lower the version: the SessionStart reconciler (`engine-version-sync`) reconciles upward automatically but never lowers a pin.

Engine version is **per-project**: any version ≥ 4.6 is accepted; there is no default version, it comes from `GODOT_BIN` (see `.playdreams/engines/godot/VERSION.md`).
