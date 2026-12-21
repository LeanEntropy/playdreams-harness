# 3D Character Studio

**The Characters tab in the Art Studio shows and edits rigged 3D characters. It sits after Sprites.** It works on the characters under `art/characters/` in your project.

## What it does

Pick a character in the library to open the 3D viewer. The panes are:

- **Overview:** model facts, outfit colours and hand loadouts (what the character holds).
- **Animation:** play, scrub, compare and blend clips. Add sound events.
- **Face:** expressions, face clips and webcam capture.
- **Parts:** label body parts and save selections.
- **Rig:** skeleton map, weights, bone edits and spring preview.
- **Sources:** where each revision came from.
- **Export:** checks the model for your engine and publishes it to the game.

Bones, sockets and held items rotate with a Blender-style gizmo. Drag a red, green or blue ring to turn around that axis. The white ring turns around the view. The inner ball rolls freely. Press R to rotate, then X, Y or Z to lock an axis. Hold Ctrl for 5 degree steps. Esc cancels.

Outfit colours come from your art direction palette.

## Local jobs

Some actions run Blender in the background: baking a colour, editing the rig, rendering a portrait, splitting parts and saving springs. These jobs are **off by default**. Turn on **Local Blender jobs** in the tab's Settings. They need Blender and Node 22.13 or newer. The toggle shows only when Blender is found. Jobs cost nothing and you can cancel them.

## Jen's tools

Jen works on characters through her `char_` tools. They appear once your project has a character. Every change she makes is recorded with her name, so the Sources pane shows who did what.

## Publishing to the game

Nothing reaches your game without your approval.

- In Export, **Publish to game** is your own click.
- When Jen publishes, the studio shows you an approval card. It costs $0. She publishes only after you approve it.

Publishing writes the model and a manifest into the game's export folder. The manifest carries the sockets, loadouts, items with their licences, springs and face clips.

## Engine setup

Install the character runtime into your game once:

```sh
node .playdreams/scripts/characters-engine.mjs install
node .playdreams/scripts/characters-engine.mjs check
```

It copies the Godot addon or the Unity package into the game folder. Running it again is safe. A file you edited is kept unless you add `--force`. Add `--dry-run` to see what would change.

To prove a character works in the engine, run a proof. It uses a scratch copy and never writes your game:

```sh
node .playdreams/scripts/characters-godot-proof.mjs --character <id>
node .playdreams/scripts/characters-unity-proof.mjs --character <id>
```

Put `GODOT_BIN` in your `.env` so the harness finds Godot ([engine setup](engine-setup.md)). Unity is found through `UNITY_EDITOR` or Unity Hub. Both proofs pass on Godot 4.8 and Unity 6000.7.

## Sketchfab privacy

Sketchfab search and import are optional. They appear only when your `.env` holds `SKETCHFAB_API_KEY`. A search sends only the search words to Sketchfab, never project details. An import shows you the licence terms first and waits for your decision. Jen cannot approve it.
