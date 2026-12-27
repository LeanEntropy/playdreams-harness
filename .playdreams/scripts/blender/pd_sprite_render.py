"""Render a model from a FIXED orthographic rig into one transparent PNG per direction.

Presets: iso8 = 8 azimuths at 30 deg elevation; top4 / top16 = 4 / 16 azimuths at 60 deg.
One ortho scale for every direction (fit to the widest view, or pinned with --ortho-scale so a
whole asset set shares one pixels-per-unit). The sun turns with the camera, so every direction is
lit the same. Prints PD_RESULT {ok, frames, orthoScale, pxPerUnit, elevation, view}.
Ortho framing adapted from scenario-labs/skills skills/dcc/blender/scenario-blender-expert/
scripts/bx_review.py (MIT, (c) 2026 Scenario).
"""
import argparse
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True  # no __pycache__ beside the harness's own files

import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import pd_common as pd  # noqa: E402

PRESETS = {"iso8": (8, 30.0), "top4": (4, 60.0), "top16": (16, 60.0)}


def view_dir(az_deg, el_deg):
    az, el = math.radians(az_deg), math.radians(el_deg)
    return Vector((math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el)))


def look_rotation(direction):
    """Quaternion that points an object's -Z along -direction (camera or sun at +direction)."""
    return (-direction).to_track_quat("-Z", "Y")


def fit_scale(corners, center, dirs, margin):
    half = 0.0
    for d in dirs:
        q = look_rotation(d)
        right, up = q @ Vector((1, 0, 0)), q @ Vector((0, 1, 0))
        for c in corners:
            v = c - center
            half = max(half, abs(v.dot(right)), abs(v.dot(up)))
    return 2.0 * half * margin


def main():
    ap = argparse.ArgumentParser(prog="pd_sprite_render")
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--view", choices=sorted(PRESETS), default="iso8")
    ap.add_argument("--elevation", type=float)
    ap.add_argument("--size", type=int, default=256)
    ap.add_argument("--ortho-scale", type=float)
    ap.add_argument("--margin", type=float, default=1.05)
    ap.add_argument("--render", choices=["eevee", "workbench", "cycles"], default="eevee")
    a = ap.parse_args(pd.script_args())
    count, default_el = PRESETS[a.view]
    el = default_el if a.elevation is None else a.elevation
    if not 0.0 <= el <= 89.0:
        raise ValueError("--elevation must be within 0..89 degrees")

    objs = pd.load_model(os.path.abspath(a.model))
    if not objs:
        raise RuntimeError(f"no mesh objects in {a.model}")
    scene = bpy.context.scene
    corners = pd.world_corners(objs)
    center = sum(corners, Vector()) / len(corners)
    azimuths = [i * 360.0 / count for i in range(count)]
    dirs = [view_dir(az, el) for az in azimuths]
    scale = a.ortho_scale or fit_scale(corners, center, dirs, a.margin)
    radius = max((c - center).length for c in corners) + 1.0

    cam_data = bpy.data.cameras.new("pd_cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = scale
    cam_data.clip_start = 0.01
    cam_data.clip_end = radius * 4.0
    cam = bpy.data.objects.new("pd_cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    sun = bpy.data.objects.new("pd_sun", bpy.data.lights.new("pd_sun", "SUN"))
    sun.data.energy = 3.0
    scene.collection.objects.link(sun)
    world = bpy.data.worlds.new("pd_world")
    world.color = (0.25, 0.25, 0.25)
    scene.world = world
    pd.set_engine(scene, a.render)
    pd.png_output(scene, a.size)

    out_dir = os.path.abspath(a.out)
    os.makedirs(out_dir, exist_ok=True)
    frames = []
    for i, (az, d) in enumerate(zip(azimuths, dirs)):
        cam.location = center + d * radius * 2.0
        cam.rotation_mode = "QUATERNION"
        cam.rotation_quaternion = look_rotation(d)
        sun.rotation_mode = "QUATERNION"
        sun.rotation_quaternion = look_rotation(view_dir(az + 45.0, min(el + 20.0, 85.0)))
        path = os.path.join(out_dir, f"dir_{i:02d}.png")
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        frames.append({"index": i, "azimuth": az, "path": path})

    pd.emit({"ok": True, "frames": frames, "orthoScale": scale, "pxPerUnit": a.size / scale,
             "elevation": el, "view": a.view})


main()
