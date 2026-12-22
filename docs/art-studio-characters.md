# 3D Character Studio

**The Characters tab in Art Studio (after Sprites) shows and edits the rigged 3D characters under `art/characters/`.**

## What it does

Pick a character to open the viewer. Panes:

- **Overview:** model facts, outfit colours (from your art-direction palette), hand loadouts.
- **Animation:** play, scrub, compare and blend clips; add sound events.
- **Face:** expressions, face clips, webcam capture.
- **Parts:** label body parts, save selections.
- **Rig:** skeleton map, weights, bone edits, spring preview.
- **Sources:** where each revision came from.
- **Export:** checks the model for your engine and publishes it to the game.

Bones, sockets and held items rotate with a Blender-style gizmo: drag a red, green or blue ring for that axis, the white ring for the view axis, the inner ball to roll freely. Or press R, then X, Y or Z to lock an axis. Ctrl snaps to 5 degrees; Esc cancels.

## Local Blender jobs

Baking a colour, editing the rig, rendering a portrait, splitting parts and saving springs run Blender in the background. They are **off by default**: turn on **Local Blender jobs** in the tab's Settings (shown only when Blender is found; needs Node 22.13+). They cost nothing and can be cancelled.

## Jen's tools

Jen works on characters through her `char_` tools, available once the project has a character. Each change is recorded with her name in the Sources pane.

## Publishing to the game

Nothing reaches your game without your approval: **Publish to game** is your own click, and when Jen publishes she waits for your approval card ($0). Publishing writes the model and a manifest (sockets, loadouts, items with licences, springs, face clips) into the game's export folder.

## Engine setup

Install the character runtime into your game once (safe to rerun; edited files are kept unless `--force`; `--dry-run` previews):

```sh
node .playdreams/scripts/characters-engine.mjs install
node .playdreams/scripts/characters-engine.mjs check
```

Prove a character works in the engine (uses a scratch copy, never writes your game):

```sh
node .playdreams/scripts/characters-godot-proof.mjs --character <id>
node .playdreams/scripts/characters-unity-proof.mjs --character <id>
```

Godot is found through `GODOT_BIN` ([Engine setup](engine-setup.md)); Unity through `UNITY_EDITOR` or Unity Hub. Both proofs pass on Godot 4.8 and Unity 6000.7.

## Sketchfab

Sketchfab search and import appear only when `.env` holds `SKETCHFAB_API_KEY`. A search sends only the search words. An import shows the licence terms first and waits for you; Jen cannot approve it.
