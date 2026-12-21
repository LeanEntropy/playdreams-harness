# Attribution — vendored `blender-image-to-3d` skill

- **Source:** https://github.com/majidmanzarpour/blender-game-skills `skills/blender-image-to-3d/` directory.
- **Commit:** `f0ef29385a03de139957e6f700b801cdc00b7e29` (2026-09-23).
- **License:** MIT (Majid Manzarpour, copyright 2026).
- **Vendored:** 2026-09-27.
- **Taken:** `SKILL.md`, `scripts/` (8 files: `init_master.py`, `review_render.py`,
  `compose_review.py`, `world_gate.py`, `validate.py`, `bake_maps.py`, `export_delivery.py`,
  `roundtrip.py`), `references/` (`blender-5-notes.md`, `categories.md`,
  `delivery-and-acceptance.md`, `rigging-animation.md`), `assets/build_template.py`.
- **Dropped:** the repo's top-level `README.md` (installer instructions for the upstream `npx
  skills add` CLI) and the skill's `evals/evals.json` (upstream eval-harness prompts, not agent
  instructions) — matching the `blender-skills` precedent (attribution file only, no upstream
  installer doc, no test/eval fixtures).

This directory is a **pinned snapshot**, copied verbatim — not a live route, not a submodule, not
auto-synced. Do not hand-edit its contents beyond a deliberate, logged safety fix; if the upstream
skill improves, re-vendor deliberately (re-copy at a new commit, update the commit/date above).

## Safety scan

Every file (`SKILL.md`, `references/*`, `scripts/*`, `assets/build_template.py`) was read in full
and grepped for: prompt-injection / "ignore previous instructions" phrasing; calls to a remote
API/MCP or any paid/remote service; fetching and executing remote code; installing packages or
add-ons from the network; reading credentials/secrets/env files; edits to Claude/agent settings,
hooks or permissions; disabling safety checks; destructive file operations outside the asset's own
working directory; and unsanitized shell/network calls (`subprocess`, `os.system`, `shell=True`,
`requests`/`urllib`/`socket`).

**Findings:** none. The one upstream network-install instruction (`npx skills add ...` /
`pip install pillow`) lives only in the repo's top-level `README.md`, which was **not vendored** —
`SKILL.md` itself never tells the agent to fetch or install anything; it only names Pillow as a
prerequisite for `scripts/compose_review.py` (the one script that runs outside Blender's bundled
Python) and points at `$BLENDER_BIN` / `PATH` / the macOS app path to resolve the Blender binary.
No `subprocess`/`os.system`/`shell=True`/network calls, no credential or `.env` reads, no
settings/hook edits, and no destructive filesystem operation outside the asset's own folder
(`<asset>/build/`, `<asset>/review/`, `<asset>/textures/`, `<asset>/exports/`) were found across
the 14 vendored files (1 `SKILL.md` + 8 `scripts/*.py` + 4 `references/*.md` + 1
`assets/build_template.py`). `bpy.data.objects.remove(...)` calls are scoped to objects the
build script itself owns inside the open `.blend`, not the filesystem. No edit was needed.

## House note — hand-off to `blender-assets`

This skill's own exported GLB/FBX (`scripts/export_delivery.py`) is a **source asset**, not a
shipped one. Route it through this harness's `blender-assets` skill
(`.playdreams/skills/blender-assets/SKILL.md`) for the mesh audit, triangle budget, texel density
and per-engine export (`.glb` for Godot/web, `.fbx` for Unity) before it lands in a game's `art/`
tree — this skill's own budget tiers and acceptance checklist are a starting point, but **this
harness's budgets win** where the two disagree.

## Refresh procedure

1. Pick the new upstream commit.
2. Replace this directory's contents with a fresh copy of `skills/blender-image-to-3d/` at that
   commit (still dropping `README.md` and `evals/`).
3. Re-run the safety scan above against the new content; apply (or retire) any safety edit found.
4. Update the commit hash + vendored date here.
5. Re-run `node .playdreams/scripts/projection-build.mjs --check` (confirm nothing else regressed).
