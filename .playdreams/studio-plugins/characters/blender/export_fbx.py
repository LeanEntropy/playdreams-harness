"""Convert a reviewed, self-contained GLB inside the isolated worker."""
from pathlib import Path
import json
import sys

import bpy

root = Path(sys.argv[sys.argv.index("--") + 1])
bpy.ops.wm.read_factory_settings(use_empty=True)
if bpy.ops.import_scene.gltf(filepath=str(root / "model.glb")) != {'FINISHED'}:
    raise RuntimeError("GLB import failed")

if bpy.ops.export_scene.fbx(
    filepath=str(root / "result.fbx"), object_types={'ARMATURE', 'MESH', 'EMPTY'},
    add_leaf_bones=False, use_mesh_modifiers=False, bake_anim=True,
    bake_anim_use_all_actions=True, bake_anim_use_nla_strips=False,
    bake_anim_simplify_factor=0, path_mode='COPY', embed_textures=True,
    axis_forward='-Z', axis_up='Y',
) != {'FINISHED'}:
    raise RuntimeError("FBX export failed")
print("PD_RESULT " + json.dumps({"ok": True, "out": "result.fbx"}))
