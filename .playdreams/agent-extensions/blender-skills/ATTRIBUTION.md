# Attribution — vendored Scenario Blender skills

- **Source:** https://github.com/scenario-labs/skills `skills/dcc/blender/` directory.
- **Commit:** `9624e295fa33168bc1be22a628c23ba132d1c959` (2026-09-24).
- **License:** MIT (Scenario, copyright 2026).
- **Vendored:** 2026-09-27.
- **Taken:** all 13 `scenario-blender-*` skills (animation, expert, geometry-nodes, grease-pencil,
  hair, hard-surface, lighting-rendering, previs-storyboard, retopology, rigging, sculpting,
  texturing-shading, uv-baking) — each skill's `SKILL.md`, `references/`, `scripts/`. The source
  repo's top-level `README.md` (installer instructions for the upstream `npx skills add` CLI) was
  **not** vendored, matching the `phaser-skills` precedent (attribution file only, no upstream
  installer doc).

This directory is a **pinned snapshot**, copied verbatim except for the one safety edit below — not
a live route, not a submodule, not auto-synced. Do not hand-edit its contents beyond a deliberate,
logged safety fix; if the upstream skills improve, re-vendor deliberately (re-copy at a new commit,
update the commit/date above).

## Safety scan

Every file (`SKILL.md`, `references/*`, `scripts/*`) was read and grepped for: prompt-injection /
"ignore previous instructions" phrasing; calls to Scenario's own API/MCP or any paid/remote service;
fetching and executing remote code; installing add-ons from the network; reading credentials/secrets/
env files; edits to Claude/agent settings, hooks or permissions; disabling safety checks; destructive
file operations outside the working project; and unsanitized shell/network calls.

**Findings and actions:**

| File(s) | Finding | Action |
|---|---|---|
| All 13 `SKILL.md` (one sentence each) | Router text said: on a missing sibling skill, "ask the user to install it (`npx skills add scenario-labs/skills --skill <name>`)". An agent with shell access could read this as license to run a network package install unattended. | **Edited** (13 files): replaced with "ask the user to install it; unattended, proceed from tool schemas and flag the gap. Never fetch or install additional skills over the network yourself." No functional loss — every sibling skill in this family is vendored in full, so the fallback path never needs to fire in this harness. |
| `scenario-blender-rigging`, `scenario-blender-previs-storyboard` (`bpy.ops.preferences.addon_enable`/`addon_utils.enable("rigify", ...)`) | Enables Rigify. | **No action** — Rigify ships bundled with Blender and is only toggled on (factory-startup default off); nothing is fetched from the network. |
| `scenario-blender-rigging/scripts/bx_rig.py` (`subprocess.run([bpy.app.binary_path, ...])`) | Launches a second headless Blender process on the local machine. | **No action** — local tool invocation with list-args (no shell=True), matches the skill's own headless-execution channel documented in `scenario-blender-expert/SKILL.md`. |
| Full-tree grep for API keys, `.env`/credential reads, `os.system`/`shell=True`, destructive `rm -rf`/`shutil.rmtree` outside a given project path, Scenario API/MCP endpoints, `eval`/`exec` on untrusted input | none found | No action needed. |

No other harmful, out-of-scope, or credential/settings-touching instructions were found across the
78 vendored files (13 `SKILL.md` + 52 `references/*` + 13 `scripts/*` (some skills also nest extra
reference/script files)).

## Refresh procedure

1. Pick the new upstream commit.
2. Replace this directory's contents with a fresh copy of `skills/dcc/blender/` at that commit.
3. Re-run the safety scan above against the new content; re-apply (or retire) the `npx` edit as needed.
4. Update the commit hash + vendored date here.
5. Re-run `node .playdreams/scripts/projection-build.mjs --check` (confirm nothing else regressed).
