# PlayDreams Characters for Godot

Godot 4.6 or newer. `characters-engine.mjs install` copies this folder to
`<gameDir>/addons/playdreams_characters`. Point the import script of each published character GLB
(`<export>/<id>/<id>.<sha256>.glb`) at `character_import.gd`. The export folder holds `manifest.json`.

## What the importer sets

Every manifest (schemaVersion 1 or 2) sets these scene metas: `playdreams_character`,
`playdreams_revision`, `playdreams_outfit`, `playdreams_sha256` and `playdreams_clips`. When the GLB
carries them, it also sets `playdreams_eye_atlas` and `playdreams_head_offset`.

A schemaVersion 2 manifest can also set these metas. Each one is set only when the entry has the field:

| Meta | Manifest field | Type |
|---|---|---|
| `playdreams_sockets` | `sockets` | Dictionary of socket name to `{bone, pos, quat}` |
| `playdreams_loadouts` | `loadouts` | Dictionary of loadout name to `{mode, items: [{socket, item, itemRev}]}` |
| `playdreams_default_loadout` | `defaultLoadout` | String |
| `playdreams_springs` | `springs` | Array of `{chain, stiffness, damping, gravity, radius, colliders}` |
| `playdreams_face_clips` | `faceClips` | Array of `{name, dur, path, sha256}` |

A v1 manifest imports the same way it always has.

The importer also puts back small body movements. Godot's own import removes position keys that are small
in the rig's unit, and under an armature scaled by 100 that is up to several centimetres of a walk or a
crouch. Clips that end in `-loop` or `-cycle` are found under the shorter name Godot gives them. If a movement can't be matched, for example
because retargeting removed it, a warning in Godot names the clip and the bone. A model imported before
this version keeps the loss: update the addon with
`characters-engine.mjs install`, then select the GLB and click **Reimport**.

## Publishing again

The metas are read from `manifest.json` at import time. Publishing from the studio marks each changed
model's `.import` file (key `playdreams_manifest` in `_subresources`), so Godot reimports it when the
editor gets focus or on the next `--import`. Commit the `.import` file with the manifest. A game
published by an older harness catches up on its next publish. To update it without publishing, select
the GLB and click **Reimport**.

## Head offset

Wire the head offset with `head_offset.gd`:

```gdscript
var offset := preload("res://addons/playdreams_characters/head_offset.gd").new()
offset.bind(scene, "Greeting", joint_node_index, skeleton, skeleton.find_bone("Head"))
# Each frame, after the body animation has been evaluated:
offset.seek(seconds)
```

`joint_node_index` is the glTF node index stored in `playdreams_head_offset.node`. Map it to your
imported bone yourself. `reset()` restores the bone's pose.

## Eye atlas

`playdreams_eye_atlas` names the eye mesh node and its baked atlas playback. Drive it with
`eye_atlas.gd` (see that script's `bind`).

## Sockets and loadouts

```gdscript
var loadout := PlayDreamsCharacterLoadout.new()
add_child(loadout)
var entry := {
	"sockets": scene.get_meta("playdreams_sockets", {}),
	"loadouts": scene.get_meta("playdreams_loadouts", {}),
	"defaultLoadout": scene.get_meta("playdreams_default_loadout", ""),
}
loadout.setup(skeleton, entry, "res://characters")  # the export folder with manifest.json
loadout.loadout_changed.connect(func(loadout_name: StringName) -> void: print(loadout_name))
loadout.apply_loadout(&"Lantern walk")
```

`setup` adds one `BoneAttachment3D` named `Socket_<socket>` under the skeleton for each socket. Each one
gets an `Offset` child at the socket's bone-local `pos` and `quat`. `apply_loadout` puts each carried
item's scene under that socket's `Offset`. `free` and `reserved` loadouts place nothing. `reserved`
means the game owns both hands.

Each item resolves through `manifest.json` `items`. The item's `rev` must equal the loadout's
`itemRev`, and the path must be `items/<id>.<sha256>.glb`. If any check fails, `apply_loadout`
returns `false` and the current items stay. Freeing the loadout node also removes its socket nodes.

## Springs

```gdscript
var simulator := PlayDreamsCharacterSprings.build(skeleton, scene.get_meta("playdreams_springs", []))
```

`build` adds one `SpringBoneSimulator3D` (Godot 4.4 or newer) named `PlayDreamsSprings` under the
skeleton and returns it. Each spring is one setting. Each collider is a child
`SpringBoneCollisionSphere3D`. `build` returns `null` and adds nothing when any of these is true:

- a bone is missing;
- a chain is not one parent line;
- a field has the wrong type.

## Game look settings

Settings that were saved in the studio for the game's own effects are read from the manifest while the
game runs. They are not on the imported scene:

```gdscript
var look := PlayDreamsCharacterExtensions.values("fox", "local-wet-coat", "res://characters")
material.set_shader_parameter("wetness", look.get("wetness", 0.0))
```

A publish that changed only these settings does not reimport the model.
`values` returns an empty Dictionary when nothing was published. For an exported game, add `*.json` to
**Filters to export non-resource files** in the export preset. Without it the exported game has no
`manifest.json`, so carried items and these settings are missing.

## Pictures in the studio

For pictures in the studio, a node of the preview scene has these two functions:

```gdscript
func playdreams_extension_id() -> StringName:
	return &"local-wet-coat"

func playdreams_apply(values: Dictionary, seconds: float) -> void:
	material.set_shader_parameter("wetness", values.get("wetness", 0.0))
```

## Unit mapping

The manifest uses metres, glTF axes and Y up. Godot does too, so lengths and directions map 1:1. The
studio solver runs fixed 120 Hz substeps. Its stiffness and damping convert at that step:

| Manifest | Godot | Mapping |
|---|---|---|
| `sockets[s].pos` (m, bone-local) | `Socket_<s>/Offset.position` | 1:1 |
| `sockets[s].quat` `[x, y, z, w]` (bone-local) | `Socket_<s>/Offset.quaternion` | 1:1, `Quaternion(x, y, z, w)` |
| `sockets[s].bone` | `BoneAttachment3D.bone_name` | 1:1 |
| `springs[i].chain[0]` / last | `set_root_bone_name` / `set_end_bone_name` | 1:1. The end bone is extended by its rest length |
| `springs[i].radius` (m) | `set_radius` | 1:1 |
| `springs[i].colliders[c].bone` | `SpringBoneCollisionSphere3D.bone_name` | 1:1 |
| `springs[i].colliders[c].offset` (m) | `SpringBoneCollisionSphere3D.position_offset` | 1:1 |
| `springs[i].colliders[c].radius` (m) | `SpringBoneCollisionSphere3D.radius` | 1:1 |
| `springs[i].gravity` (vector) | `set_gravity_direction` | normalised vector (down when zero) |
| `springs[i].gravity` length | `set_gravity` | length / 120 |
| `springs[i].stiffness` | `set_stiffness` | stiffness / 120 |
| `springs[i].damping` | `set_drag` | 1 - exp(-damping / 120) |

`PlayDreamsCharacterSprings.godot_settings(spring)` returns the converted values.

The Godot solver is not the studio solver. Treat the result as a close match, not a copy.
