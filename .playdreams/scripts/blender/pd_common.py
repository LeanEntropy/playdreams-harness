"""Shared helpers for PlayDreams headless Blender scripts (Blender 4.2 LTS and newer).

Launch contract (blender-run.mjs):
  blender -b [file.blend] --factory-startup --python-exit-code 1 -P <script> -- <args>
Parse only the args after `--`. Let exceptions propagate so --python-exit-code turns
them into exit 1. Print exactly one final `PD_RESULT <json>` line.
Adapted from scenario-labs/skills skills/dcc/blender/scenario-blender-expert/
references/bpy-reliability.md (MIT, (c) 2026 Scenario).
"""
import json
import os
import sys

import bpy
from mathutils import Vector

RESULT_PREFIX = "PD_RESULT "


def script_args():
    argv = sys.argv
    return argv[argv.index("--") + 1:] if "--" in argv else []


def emit(result):
    print(RESULT_PREFIX + json.dumps(result, separators=(",", ":")), flush=True)


def load_model(path):
    """Mesh objects of the model. A .blend was already opened (passed before -P)."""
    ext = os.path.splitext(path)[1].lower()
    if ext == ".blend":
        return [o for o in bpy.context.scene.objects if o.type == "MESH"]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    else:
        raise ValueError(f"unsupported model type {ext} (use .blend, .glb, .gltf, .obj or .fbx)")
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def world_corners(objs):
    """World-space bounding-box corners; matrix_world is stale until the view layer updates."""
    bpy.context.view_layer.update()
    return [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]


def set_engine(scene, name):
    if name == "workbench":
        scene.render.engine = "BLENDER_WORKBENCH"
    elif name == "cycles":
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 32
        scene.cycles.device = "CPU"
    else:
        try:
            scene.render.engine = "BLENDER_EEVEE_NEXT"  # Blender 4.2 to 4.x
        except TypeError:
            scene.render.engine = "BLENDER_EEVEE"  # Blender 5.x


def png_output(scene, size):
    r = scene.render
    r.resolution_x = size
    r.resolution_y = size
    r.resolution_percentage = 100
    r.film_transparent = True
    s = r.image_settings
    if hasattr(s, "media_type"):
        s.media_type = "IMAGE"  # Blender 5.x: set before file_format
    s.file_format = "PNG"
    s.color_mode = "RGBA"
    s.color_depth = "8"
    scene.view_settings.view_transform = "Standard"
