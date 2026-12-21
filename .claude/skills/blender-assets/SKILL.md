---
name: blender-assets
description: Jen turns 3D models into game art with headless Blender — directional sprite sheets from a fixed orthographic rig for 2D games, audited low-poly props exported per engine (Godot/web .glb, Unity .fbx), and the inspection and cleanup of an imported or AI-generated rigged GLB (helper meshes, scale, facing, clips, re-import check). Use when a character or prop exists (or can be made) as a 3D model and needs sprites from several angles or a clean, budgeted export, or when asked to inspect, clean, validate or "fix" a downloaded or generated GLB for the game, or render it beside its reference. Blender is optional; the skill says so and stops when it is absent.
---
<!-- GENERATED from .playdreams/skills/blender-assets/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Blender Assets

A production METHOD inside the chosen art source, not a fourth source. Output lands in Jen's
`art/` tree inside the game directory.

## 0. Preflight

`node .playdreams/scripts/blender-bin.mjs`. Exit 2 means no Blender 4.2+: report the printed
install hint (`winget install --id BlenderFoundation.Blender -e`, `brew install --cask blender`,
or set `BLENDER_BIN` in the project `.env`) and stop. Never fake a render.

## 1. Sprite sheet (2D games)

```bash
node .playdreams/scripts/blender-sprites.mjs --model hero.glb --out <gameDir>/art/sprites/hero --view iso8 --size 256
```

- `iso8` = 8 directions at 30 deg; `top4` / `top16` = 4 / 16 directions at 60 deg; `--elevation` overrides.
- One camera scale for every direction, one union crop for every frame: directions stay registered.
- **Pin the scale for a set.** The pass line prints `--ortho-scale S`; pass the same `S` for every
  asset in the set so they share one pixels-per-unit.
- `--render eevee` (default), `workbench` (flat, always works headless), `cycles` (CPU, slow).
- Output: `<name>.png` + `<name>.sheet.json` (atlas contract + `directions`, `pxPerUnit`) and one
  PNG per direction. Run `jen-asset-qa.mjs --grid` on the sheet, then the normal Jen verdict.

## 2. Low-poly prop (3D games)

```bash
node .playdreams/scripts/blender-prop.mjs --model crate.blend --engine godot --out <gameDir>/art/props/crate.glb --tri-budget 1500
```

- Fails on any n-gon, non-manifold edge, loose vertex or edge, zero-area face, or triangles over
  budget; boundary edges are reported (cards and planes are legitimate). Nothing is written to the
  game on a fail.
- Godot and web get `.glb` (`export_apply`, normals, +Y up). Unity gets `.fbx` (native import);
  `--format glb` when the project has glTFast.
- Budgets (mobile guide): small prop 300-800 tris, hero prop 1,500-3,000.
- Texel density targets (px per metre): FPS world 1024, weapon 2048, third person 512, top-down 256.
- Materials: for games route AO through a `glTF Material Output` group so the exporter writes a
  separate `occlusionTexture`; normal maps are OpenGL convention (Blender, glTF, Unity, Godot).

## 3. Imported or generated rigged GLB (inspect, clean, prove)

This section is the ONE owner of GLB inspection and QA; a provider pipeline (Tripo, Meshy, a
Sketchfab download) does its provider steps, then hands the file here.

```bash
node .playdreams/scripts/blender-glb.mjs inspect --model hero.glb [--stills <scratch dir>]
node .playdreams/scripts/blender-glb.mjs clean --model hero.glb --out <gameDir>/art/chars/hero.glb \
  --height 1.7 --facing +Z --expect-clips Idle,Walk [--in-place] [--tex-max 1024] [--report r.json]
```

- **Inspect first** and read the `roles` list. A helper is found by ROLE, never by name: not
  skinned, not parented to the rig, untextured, small. A loose mesh that fails any of those is
  KEPT with a note (it will not follow the rig); a tiny skinned eye survives even when it is
  called `Icosphere`. The user's call wins: `--keep a,b` / `--remove a,b`.
- **Clean** removes the helpers, turns the model to `--facing` (glTF front is `+Z`; ask the
  engine's convention), scales to `--height` metres with the feet at z=0 (through a `Root`
  parent, never the armature), shrinks textures over `--tex-max`, then RE-IMPORTS the export and
  checks every promise: helpers gone, every other mesh kept, height within 1%, feet at 0,
  facing, joint count, every source clip present and non-empty, `--expect-clips` present, and
  with `--in-place` no clip travelling over 5% of the height. Only a pass writes `--out`.
- **Look at it.** `--stills` renders front, side and three-quarter views of the rest pose; open
  them. Against an approved reference, load the GLB into a NEW `.blend` and use
  `blender-image-to-3d`'s `review_render.py --blend <new> --ref-cam AZ EL LENS --mode material`
  plus `compose_review.py` (reference-camera compare sheet) before calling the quality close.
- Things the verdict cannot see, check by eye: UV tears after a decimation (`--mode checker`),
  a pale or washed albedo next to the concept, a merged clip (one long action holding several
  moves: split it before export), a root that walks off when the game expects in-place.
- Props without a rig still go through Section 2's audit and budget.

## Live Blender (MCP) or headless

- A Blender MCP (the user's add-on, listening on port 9876) is for LOOKING and iterating: open a new scene
  or a temporary copy, never the user's working file, and never save over it.
- Fall back to headless when the port is closed or the agent has no MCP (Codex, a dispatch).
  Anything that must be reproducible (a cleanup, an export, a check) runs headless through the
  scripts above, so it can be re-run; keep your own `.py` next to the output, in the repo.
- Downloads: CC0 or CC-BY only, credit recorded with the asset.

## Reliability rules (for any bpy you write)

- Launch only through `blender-run.mjs` (`-b`, `--factory-startup`, `--python-exit-code 1`, args
  after `--`, one final `PD_RESULT` line). A run with no result line did not finish.
- Every run is bounded: 5 minutes by default (`blender-glb.mjs --timeout-sec N` for a heavy
  model; `timeoutMs` when you call `runBlender`). A timeout stops only the process that run started. Never kill Blender by image name
  (`taskkill /IM blender.exe`): that closes the user's own session and unsaved work.
- Never write over an input `.blend`; `blender-run.mjs` hashes it before and after and fails the
  run if it changed. Save to a new path.
- In a script, start from `read_factory_settings(use_empty=True)` before importing.
- Prefer the data API to `bpy.ops`; no `view3d.*`, timers, modal operators or undo in `-b` runs.
- `view_layer.update()` before reading `matrix_world`; measure through `evaluated_get()` and always
  `to_mesh_clear()`; iterate `bpy.data.objects[:]` copies when renaming or removing.

Out of scope here: rigging, sculpting, retopology, UV baking pipelines, geometry nodes, grease pencil.
For those, open the vendored Blender family in `.playdreams/agent-extensions/blender-skills/` —
start with `scenario-blender-expert` (it routes to the others), and still launch every run through
`blender-run.mjs`.

Reference image (concept art, photo, turnaround, sketch) to a NEW 3D model from scratch — gated
phases with rendered evidence against the reference, through rig/animation/export — is a separate
job: the vendored `blender-image-to-3d` in `.playdreams/agent-extensions/blender-image-to-3d/`
(its own `SKILL.md`). Its own GLB/FBX export is a source asset, not a shipped one: hand the result
back through this skill's Section 2 (mesh audit, triangle budget, texel density, per-engine
export) before it lands in `art/` — this harness's budgets win over that skill's own tiers.

Method adapted from scenario-labs/skills `skills/dcc/blender` (MIT, (c) 2026 Scenario).
