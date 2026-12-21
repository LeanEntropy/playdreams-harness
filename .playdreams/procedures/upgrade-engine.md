# Procedure — upgrade a project's Godot engine version

**Principle:** the Godot binary is the single source of truth. The version is derived from
`godot --version`; every other pin is a cache the harness reconciles for you. Engine version is
**per-project**: any version ≥ 4.6 is accepted; there is no default version, it comes from
`GODOT_BIN` — see `../engines/godot/VERSION.md`.

## The near-zero-touch path (what you actually do)

1. Install the new Godot editor **binary** and its **export templates** (web/Android as your targets
   need). Templates must match the exact build — Godot loads only the `<full>.stable` dir (e.g.
   `4.7.stable`).
2. Point `.env` `GODOT_BIN` at the new binary. On Windows also `setx GODOT_BIN "<path>"` so the bundled
   MCP (which reads **only** the OS env, never `.env`) sees it.
3. **Restart Claude Code** (the MCP reloads `GODOT_BIN` only on restart).

That's it. On the next session the `engine-version-sync` SessionStart hook derives the version and
reconciles `config.json`, `engine-maps/godot.json`, `scope-state.json` `engine.engineVersion`, and
`Game/project.godot` `config/features` — printing exactly what it changed. If it detects an OS-vs-`.env`
`GODOT_BIN` disagreement or missing target templates, it says so with the fix.

## The explicit path — `/upgrade-engine [version]` (verify, then promote)

Use it to verify a version in THIS project — a version newer than the harness has tested shows
"(untested)" until it passes — or for a deliberate per-project switch:

- `/upgrade-engine` — target the version of `.env` `GODOT_BIN`.
- `/upgrade-engine 4.8` — target 4.8 explicitly.
- `/upgrade-engine 4.7 --downgrade` — a version below any per-project pin; refused without the flag.

First point `.env` `GODOT_BIN` at a build of that version: the command refuses when the active binary
is another version, and refuses any version below the floor (4.6). It verifies FIRST, against the
target binary: **import, boot smoke, then GUT** (GUT is skipped when the project has no suite,
`tests/` + `addons/gut/`). The first failing check stops the run, nothing is written and the version
stays untested. Only on a full pass does it reconcile the per-project pins — all four or none — and
record `.playdreams/var/state/engine-verified.json`, which clears the "untested" label for this project
only. It prints the manual checklist (binary + templates + restart) it cannot do itself.

It **never edits harness files** (the validator's `validation-rules.json` stays stock).
`/upgrade-engine <older> --downgrade` is the **only way to lower** a project's version — the
SessionStart reconciler compares the binary against the HIGHEST pin and never lowers one. The pins are
the project's own: `project.godot` `config/features` and a resolved `scope-state.json` record.
`config.json` and `engine-maps/godot.json` are mirrors (install's seed, the shipped default) that
follow the pins. Update the MCP fallback default (`_deps/godot/config.ts`
`GODOT_VERSION`) by hand only when retiring an old version; it needs an MCP restart regardless.

## What is intentionally NOT auto-changed

- Prose docs (`CLAUDE.md`, `README.md`, GDD) — no behavioural effect; the project owns them.
- **Version-stamped provenance** in `coding-standards.md` ("verified in 4.6.2", `godot#NNNNN`) — these
  record where behaviour was *observed*; bumping them fabricates unverified claims.
- `_deps/godot/config.ts` `GODOT_VERSION` (MCP fallback default) — restart-gated; left to the explicit
  command / a human.

## Toggle

`HARNESS_ENGINE_AUTORECONCILE=false` in `.env` disables the SessionStart auto-reconcile (the explicit
`/upgrade-engine` command still works).
