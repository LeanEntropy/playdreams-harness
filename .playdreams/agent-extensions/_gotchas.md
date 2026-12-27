<!-- on-demand: the hard rules that bite at a specific moment — the game-directory name and doctor, the template-scan gate, the auto-route offers, the per-engine MCPs, the shared-tree pointer, and the canonical (generated vs hand-authored) layer. Read before writing game code or a new scene, when an MCP is missing, or before editing anything under .claude/, .mcp.json or _bmad/. -->
# Gotchas

The always-on halves of these rules (the self-contained game directory and never pass `gameDir`, the
engine gate, auto-routes are offers only, Figma full layers, the shared-tree commit and stash law, the
`.mcp.json` composition and key rules) stay in the doctrine's On-demand doctrine section; this file
holds the rest.

## Game directory

The **NAME is only a preference** (`Game/` for Godot/Unity, any name for web — `prototypes/<id>/`
included); **no engine gets a carve-out from the RULE**, and the choice is RECORDED, never defaulted
(`gameDirMode`; absent = unset, not permission). Prove/repair: `game-dir-doctor.mjs` (`--prove` = the
move test, `--fix` migrates via `git mv`). Full rule + the four places that must agree:
`agent-extensions/_game-containment.md`.

## Template-scan gate

**Template-scan gate** keys off `scope-state.templateScan.status` (`pending`→`matched`/`none`/
`skipped-by-user`); a PreToolUse hook hard-blocks the first NEW `.gd`/`.tscn` while `pending` (clear it
per **Working with code templates**). Editing existing files, tests and `.playdreams/code-templates/`
are never gated; Unity is gated too (its first new `.cs`/`.unity`); the web engine fails open.

## Auto-routes

**Non-blocking auto-routes (one-shot offers).** Four proactive offers — UI-template consolidation
(Jen), VFX/juice (Jen), economy model (Civi), growth model (Dani) — each detected in CODE and announced
in the SessionStart banner naming the agent + skill to run. Contracts, readiness checks, one-shot
stamps: `_auto-routes.md`.

## Engine MCPs

**Engine MCPs** (composed per engine). The hosted GDK needs the PD key (`pd-key.mjs status`).

- Godot → the `playdreams` server's `godot_*` tools (bundled, in-process) + an OPTIONAL editor bridge, never a gate (`config.json`
  `editorBridge`: absent = GoPeak, `"none"` = off; needs `GODOT_BIN`; preflight
  `engines/godot/agent-extensions/_godot-mcp-preflight.md`). New projects ship `"none"`; to add GoPeak
  set `"gopeak"`, run `mcp-build.mjs`, restart.
- Unity → the required user-installed Ivan Murzak MCP (preflight
  `engines/unity/agent-extensions/_unity-preflight.md`).
- Web → no engine MCP (empty fragment; docs via `context7`, runtime via Playwright from the
  prototype's node_modules — the harness stays zero-dep).

## Shared tree

Worktree base, killed agents: `_agent-operating-model.md` § Shared tree.

## Canonical layer

Don't edit generated files. `.playdreams/{skills,contexts,personas}/` and `.playdreams/engines/<engine>/`
are the **source of truth**; `.claude/{skills,contexts,agents}/` are **generated** (`<!-- GENERATED -->`
marker; hand-edits hook-blocked) — change the canonical, then
`node .playdreams/scripts/projection-build.mjs`. `.claude/settings.json` and `.claude/commands/` are
hand-authored.

`.mcp.json`: `/select-engine` recomposes it and MCP changes need a Claude Code restart. It is
**tracked/committed, not gitignored** — safe because it holds only `${VAR}` placeholders, never secret
values.

`_bmad/gds/` is vendored — never edit; customizations live in `.playdreams/`.
