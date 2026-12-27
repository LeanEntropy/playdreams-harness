---
name: studio-extension
description: Use when a game needs a Characters studio effect.
---
<!-- GENERATED from .playdreams/skills/studio-extension/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Studio extension

A game's own look (wet fur, a cloak in the wind) gets its own controls in the Characters tab, saved
values that are published with the character, and a picture made by the game itself. All of it lives in
the game. Never edit `.playdreams/studio-plugins/characters/` for it: an update keeps such an edit and
then the studio stops getting better there.

## Steps

1. **The look first.** Get the look and its few settings from the user or Jen. One slider that means
   something to a designer ("Wetness") beats five shader numbers.
2. **Make it:** `node .playdreams/scripts/studio-extension.mjs new <name>` (for example `wet-coat`).
   - Web: `extension.json` in `.playdreams/studio-extensions/local-<name>/` and `<prototype>/src/<name>.js`.
     Already have the effect? `--effect <path to the new .js>`, then move your code into that shape.
   - Unity: `extension.json` and `Assets/Scripts/<Name>Effect.cs` in the game.
   - Godot: there is no template. In `.playdreams/studio-plugins/characters/`, `INTEGRATION.md` has
     "Write extension.json by hand", and `engines/godot/addons/playdreams_characters/README.md` has
     "Pictures in the studio" for the scene's script.
3. **Set the fields** in `extension.json`: `range`, `toggle`, `colour` or `choice`. The defaults must
   show the character as it is without the effect.
4. **Write the effect** in the game's file. The game and the studio run the same code.
   - Web: import only `three` and `three/addons/...`. Take the time from `tick(seconds)`, not a clock.
     Change only what hangs under `root`, and undo it in `dispose()`.
   - Unity: put the component on the character's prefab and name that prefab in `preview.prefab`. Set
     values through a `MaterialPropertyBlock`, never on `sharedMaterial`, an asset or the scene.
5. **Use it in the game** too, with the published values: web, `extensions["local-<name>"]` of the
   character in the manifest; Unity, `entry.ValuesJson("local-<name>")`.
6. **Check:** `node .playdreams/scripts/studio-extension.mjs check local-<name> --live`.
7. **Show it:** the user opens the character, then **Game look**, and reloads the page if it was open.
   Jen judges the picture.

## What check means

- **PASS** with `--live`: the effect was really drawn, its settings change the picture, and the default
  values bring the first picture back. Without `--live` only the files were checked.
- **FAIL:** the line says what is wrong. An edited stock studio file also fails: move that change into
  the extension and restore the file.
- **UNVERIFIABLE:** nothing was drawn. Web needs Playwright in the prototype. Unity needs the editor
  open on this project and the character published once. Say so. Never report it as a pass.
- A note about a field with no visible effect alone is fine when it depends on another field.

## Changing one later

- Keep `id` and each field's `key`: saved values hang on them. Raise `dataVersion` when a key's meaning
  changes.
- After a harness update, `list` shows what still fits. **needs changes** names the reason and the
  release's note. The game and its saved values keep working in the meantime.

## Never

- Install someone else's extension without reading it and asking the user. It is code in their game.
- Put an address, a key or a request to a server in an effect. Its frame blocks requests, but Chrome
  still allows an empty connection to a named server (`preconnect`).
