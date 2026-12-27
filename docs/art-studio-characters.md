# 3D Character Studio

**The Characters tab in Art Studio (after Sprites) shows and edits the rigged 3D characters under `art/characters/`.**

## What it does

Pick a character to open the viewer. On the stage you can choose front, side and back views, spin, zoom, play and step clips, and save the picture as a PNG. Click the stage, then press Space to play and the arrow keys to step a frame. Panes:

- **Overview:** model facts, outfit colours (from your art-direction palette), hand loadouts.
- **Animation:** every clip in a list; play, scrub, compare and blend them; add sound events.
- **Face:** expressions, face clips, webcam capture.
- **Parts:** label body parts, save selections.
- **Rig:** skeleton map, weights, bone edits, spring preview.
- **Sources:** where each revision came from.
- **Export:** checks the model for your engine and publishes it to the game.
- **Game look:** settings for your game's own effects. Shown only when the project has a studio extension.

After you review a draft, **Workspace** and **Draft** let you compare the same frame before and after an edit. The studio keeps one draft at a time. It asks before an action on the page would drop unsaved edits; reloading the browser does not ask.

Bones, sockets and held items rotate with a Blender-style gizmo: drag a red, green or blue ring for that axis, the white ring for the view axis, the inner ball to roll freely. Or press R, then X, Y or Z to lock an axis. Ctrl snaps to 5 degrees; Esc cancels.

## Local Blender jobs

Baking a colour, editing the rig, rendering a portrait, splitting parts and saving springs run Blender in the background. They are **off by default**: turn on **Local Blender jobs** in the tab's Settings (shown only when Blender is found; needs Node 22.13+). They cost nothing and can be cancelled.

## Jen's tools

Jen works on characters through her `char_` tools, available once the project has a character. Each change is recorded with her name in the Sources pane.

## Publishing to the game

Nothing reaches your game without your approval: **Publish to game** is your own click, and when Jen publishes she waits for your approval card ($0). Publishing writes the model and a manifest (sockets, loadouts, items with licences, springs, face clips) into the game's export folder.

If a game sets **Game look** values, Export and the approval card list them, and they are published too. Afterwards:

- **Godot:** if the page says the game may still show the earlier character, select the file it names, open the Import tab and click **Reimport**. Otherwise Godot picks up new sockets, loadouts and face clips by itself when its window gets focus. Commit the `.import` file with the manifest. A game published before v1.212.0 catches up the next time you publish.
- **Unity:** select the manifest and choose **Assets > PlayDreams > Import Character Manifest**.

The studio only tells you this. It never edits a scene or prefab that already uses the character.

## Game look and studio extensions

A game can add its own controls, such as a wetness slider, in `.playdreams/studio-extensions/`. In a three.js game, **Game look** on the stage runs the game's own effect live on the character. A label always says whether the studio or the game drew the picture. Effects never start by themselves.

### Add your own setting

Ask Claude: "add a studio extension for the wet coat effect". Or make a starting point yourself, in a three.js or Unity game:

```sh
node .playdreams/scripts/studio-extension.mjs new wet-coat
```

It writes `extension.json` and a first version of the effect, and never replaces a file. By hand, for Godot too, make the folder `.playdreams/studio-extensions/local-wet-coat/` with this `extension.json`:

```json
{
  "api": 1,
  "id": "local-wet-coat",
  "label": "Wet coat",
  "engine": "web",
  "dataVersion": 1,
  "fields": [
    { "key": "wetness", "type": "range", "label": "Wetness", "min": 0, "max": 1, "default": 0 }
  ],
  "preview": { "stage": "src/wet-coat.js" }
}
```

- **id:** the same as the folder name. It starts with `local-`.
- **engine:** `web`, `unity` or `godot`.
- **fields:** 1 to 32 settings. A type is `range`, `toggle`, `colour` (like `#a0b1c2`) or `choice` (with `options`).
- **preview:** optional. `stage` is a `.js` file for three.js, `prefab` a Unity prefab (`Assets/....prefab`), `scene` a Godot scene (`res://....tscn`). Without it, you can still save and publish the settings.

The three.js file exports `mount({ root, scene, camera, size, values })`. It returns an object with `set(values)` and `tick(seconds)`, and optionally `check()` for advice in Export. It may import only three.js and its add-ons, and may be up to 512 KB.

If something is wrong, the **Game look** tab shows the reason on the extension's card.

### Check it

```sh
node .playdreams/scripts/studio-extension.mjs check local-wet-coat --live
```

Without `--live` it checks the files. With it, the effect is drawn: in a three.js game in a browser (this needs Playwright in the prototype), in a Unity game by the open editor on a published character. It passes only if the settings change the picture and the default values bring the first picture back. If nothing could be drawn, it says `UNVERIFIABLE`. For Godot, use **Refresh** in the studio.

The check also fails when one of the studio's own files is edited. Put your effect in the extension.

### After a harness update

The update, also as a dry run, lists your extensions: **ok**, or **needs changes** with the reason. An extension that needs changes is switched off in the studio only; your files, saved values and publishing are not touched. See the list again with `node .playdreams/scripts/studio-extension.mjs list`.

The update also names the studio files you edited. An extension can usually replace such an edit.

### Pictures from your engine

In a **Unity** game, click **Refresh** on the stage to get a still picture of the game's own prefab, drawn by the open Unity editor. You need:

- the editor open on the game, with the Unity bridge connected
- the character published once
- the character package installed and up to date: `node .playdreams/scripts/characters-engine.mjs install`
- an extension whose `preview.prefab` names the prefab, with a component that implements `ICharacterExtension`

A picture is drawn only when you click. After you change a setting, it says **Out of date**. After you change the clip, the time, the camera or the stage size, choose **Refresh** again. The **Game look** tab says why there is no picture, or that the prefab uses an older model. The studio never edits your prefabs or scenes.

In a **Godot** game (Windows, Godot 4.6 or later), **Refresh** draws the game's own scene. You need:

- `GODOT_BIN` set to the full path of Godot on a local drive ([Engine setup](engine-setup.md))
- the character published once and the character addon installed
- an extension whose `preview.scene` names the scene, with a node that has `playdreams_extension_id` and `playdreams_apply` (see the [addon's README](../.playdreams/studio-plugins/characters/engines/godot/addons/playdreams_characters/README.md#pictures-in-the-studio))
- the game imported. If files are new or changed, the page offers **Import in Godot**. Only your click starts it, and it is the one step here that writes to your game (Godot's `.godot` folder and import files)

Opening **Game look** starts one hidden Godot, which takes several seconds. It closes when you leave the tab, or after 5 minutes without a picture.

**Preview only games you trust.** The game's code runs while Godot draws. It cannot change your files, but it can read them, such as `.env` files, saved logins and SSH keys, and use the network.

**Only install extensions you trust.** An extension from someone else is code you add to your game, so read it first.

- An effect cannot read your studio session, save, spend, approve or publish, and it cannot send requests to the internet.
- **Known gap, in Chrome:** an effect can open an empty connection to a server it names, and that name can carry a little data. Firefox and WebKit are untested for this.
- A very heavy effect can slow or stop the browser's graphics.

## Engine setup

Install the character runtime into your game once (safe to rerun; edited files are kept unless `--force`; other line endings from git don't count as an edit; `--dry-run` previews):

```sh
node .playdreams/scripts/characters-engine.mjs install
node .playdreams/scripts/characters-engine.mjs check
```

Prove a character works in the engine (uses a scratch copy, never writes your game):

```sh
node .playdreams/scripts/characters-godot-proof.mjs --character <id>
node .playdreams/scripts/characters-unity-proof.mjs --character <id>
```

Godot is found through `GODOT_BIN` ([Engine setup](engine-setup.md)); Unity through `UNITY_EDITOR` or Unity Hub. Both proofs pass on Godot 4.8 and Unity 6000.7. Add `--old-runtime v1.211.0` to also check that a game with that release's character runtime imports what the studio publishes now.

## Sketchfab

Sketchfab search and import appear only when `.env` holds `SKETCHFAB_API_KEY`. A search sends only the search words. An import shows the licence terms first and waits for you; Jen cannot approve it. In a project with a studio extension, **Open on Sketchfab** uses a new browser tab, because the page is closed to outside frames.
