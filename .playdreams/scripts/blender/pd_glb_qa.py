"""Inspect or clean an imported (often AI-generated) rigged GLB/glTF/FBX, headless.

  --mode inspect   facts only: per-mesh role facts, joints, clips with body travel, rest-pose
                   height / min z / width / depth, facing, triangles, images.
  --mode clean     remove the named meshes (--remove; blender-glb.mjs decides WHICH by role),
                   rotate to --facing, scale to --height, put the feet at z=0, shrink textures over
                   --tex-max, and export GLB to --out. It never decides on its own what to delete.
  --stills DIR     (inspect) front / side / three-quarter workbench renders of the rest pose.

The decisions (helper or legitimate part, pass or fail) live in blender-glb.mjs, where they are
unit-tested. Prints one final PD_RESULT line. Launch only through blender-run.mjs.
Facing heuristic after art/tools blender_char_inspect.py (toe minus foot, else head minus spine).
"""
import argparse
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True  # no __pycache__ beside the harness's own files

import bpy  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

import pd_common as pd  # noqa: E402

AXES = {"+Z": (0.0, -1.0), "-Z": (0.0, 1.0), "+X": (1.0, 0.0), "-X": (-1.0, 0.0)}  # glTF -> Blender XY


def load(path):
    ext = os.path.splitext(path)[1].lower()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if ext in (".glb", ".gltf"):
        opts = {}
        # Blender 4.x+ adds an "Icosphere" bone-display widget as a scene mesh; it is not part of
        # the model and it steals mesh names (Icosphere.001), so ask the importer not to make it.
        if "disable_bone_shape" in {p.identifier for p in bpy.ops.import_scene.gltf.get_rna_type().properties}:
            opts["disable_bone_shape"] = True
        bpy.ops.import_scene.gltf(filepath=path, **opts)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    else:
        raise ValueError(f"unsupported model type {ext} (use .glb, .gltf or .fbx)")


def scene_parts():
    objs = list(bpy.context.scene.objects)
    arms = [o for o in objs if o.type == "ARMATURE"]
    # Bone custom shapes are display widgets, never model geometry.
    widgets = {pb.custom_shape for a in arms for pb in a.pose.bones if pb.custom_shape}
    meshes = [o for o in objs if o.type == "MESH" and o not in widgets]
    return meshes, arms


def rest(arms, on):
    for a in arms:
        a.data.pose_position = "REST" if on else "POSE"
    bpy.context.view_layer.update()


def bounds(meshes):
    dg = bpy.context.evaluated_depsgraph_get()
    pts = []
    for o in meshes:
        ev = o.evaluated_get(dg)
        me = ev.to_mesh()
        try:
            pts += [ev.matrix_world @ v.co for v in me.vertices]
        finally:
            ev.to_mesh_clear()
    if not pts:
        return Vector((0, 0, 0)), Vector((0, 0, 0))
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx


def facing(arm):
    """Horizontal facing in Blender world XY, or None."""
    if not arm:
        return None
    pb = {b.name: b for b in arm.pose.bones}
    names = list(pb)

    def world(n, tail=False):
        b = pb[n]
        return arm.matrix_world @ (b.tail if tail else b.head)

    def pick(word):
        hits = [n for n in names if word in n.lower()]
        left = [n for n in hits if n.lower().endswith((".l", "_l", "left")) or n.lower().startswith(("l_", "left"))]
        return (left or hits or [None])[0]

    d = None
    toe, foot = pick("toe"), pick("foot") or pick("ankle")
    if toe and foot:
        d = world(toe, tail=True) - world(foot)
    else:
        hs = [world(n) for n in names if "head" in n.lower()]
        ss = [world(n) for n in names if "spine" in n.lower() or "hips" in n.lower()]
        if hs and ss:
            d = sum(hs, Vector()) / len(hs) - sum(ss, Vector()) / len(ss)
    if d is None:
        return None
    d.z = 0
    if d.length < 1e-6:
        return None
    d.normalize()
    return [round(d.x, 4), round(d.y, 4)]


def is_skinned(o, arms):
    return any(m.type == "ARMATURE" and m.object in arms for m in o.modifiers) and len(o.vertex_groups) > 0


def on_rig(o, arms):
    p = o.parent
    while p:
        if p in arms:
            return True
        p = p.parent
    return False


def textured(o):
    for s in o.material_slots:
        m = s.material
        if m and m.node_tree and any(n.type == "TEX_IMAGE" and n.image for n in m.node_tree.nodes):
            return True
    return False


def clip_travel(arm, action, body):
    """Horizontal distance the body centre moves from the first to the last frame of a clip."""
    ad = arm.animation_data or arm.animation_data_create()
    use_nla = ad.use_nla
    ad.use_nla = False
    ad.action = action
    if hasattr(ad, "action_slot") and getattr(action, "slots", None) and ad.action_slot is None:
        ad.action_slot = action.slots[0]
    f0, f1 = action.frame_range
    sc = bpy.context.scene
    sc.frame_set(int(round(f0)))
    a0, b0 = bounds(body)
    sc.frame_set(int(round(f1)))
    a1, b1 = bounds(body)
    ad.action = None
    ad.use_nla = use_nla
    c0, c1 = (a0 + b0) / 2, (a1 + b1) / 2
    return round(math.hypot(c1.x - c0.x, c1.y - c0.y), 4)


def inspect():
    meshes, arms = scene_parts()
    arm = arms[0] if arms else None
    rest(arms, True)
    mn, mx = bounds(meshes)
    height = mx.z - mn.z
    face = facing(arm)
    tris = 0
    facts = []
    for o in meshes:
        o.data.calc_loop_triangles()
        n = len(o.data.loop_triangles)
        tris += n
        lo, hi = bounds([o])
        size = max(hi - lo)
        facts.append({
            "name": o.name,
            "verts": len(o.data.vertices),
            "tris": n,
            "skinned": is_skinned(o, arms),
            "rigParent": on_rig(o, arms),
            "textured": textured(o),
            "sizeRatio": round(size / height, 4) if height > 0 else 0,
        })
    rest(arms, False)
    fps = bpy.context.scene.render.fps / bpy.context.scene.render.fps_base
    body = [o for o in meshes if is_skinned(o, arms)] or meshes
    clips = []
    for act in bpy.data.actions:
        f0, f1 = act.frame_range
        clips.append({
            "name": act.name,
            "frames": [round(f0, 2), round(f1, 2)],
            "seconds": round((f1 - f0) / fps, 3),
            "travel": clip_travel(arm, act, body) if arm else 0.0,
        })
    images = sorted({f"{i.name} {i.size[0]}x{i.size[1]}" for i in bpy.data.images if i.size[0]})
    return {
        "meshes": facts,
        "joints": len(arm.data.bones) if arm else 0,
        "clips": clips,
        "height": round(height, 4),
        "minZ": round(mn.z, 4),
        "width": round(mx.x - mn.x, 4),
        "depth": round(mx.y - mn.y, 4),
        "facing": face,
        "tris": tris,
        "images": images,
    }


def stills(out_dir):
    meshes, arms = scene_parts()
    rest(arms, True)
    mn, mx = bounds(meshes)
    sc = bpy.context.scene
    pd.set_engine(sc, "workbench")
    pd.png_output(sc, 768)
    cam = bpy.data.objects.new("pd_cam", bpy.data.cameras.new("pd_cam"))
    cam.data.type = "ORTHO"
    sc.collection.objects.link(cam)
    sc.camera = cam
    c = (mn + mx) / 2
    span = max(mx - mn)
    cam.data.ortho_scale = span * 1.2
    os.makedirs(out_dir, exist_ok=True)
    face = facing(arms[0] if arms else None) or [0.0, -1.0]
    f = Vector((face[0], face[1], 0))
    side = Vector((-f.y, f.x, 0))
    paths = []
    for name, d in (("front", f), ("side", side), ("34", (f + side).normalized())):
        cam.location = c + d * span * 4
        cam.rotation_euler = (c - cam.location).to_track_quat("-Z", "Y").to_euler()
        sc.render.filepath = os.path.join(out_dir, f"{name}.png")
        bpy.ops.render.render(write_still=True)
        paths.append(sc.render.filepath)
    return paths


def clean(a):
    removed = []
    for o in list(bpy.context.scene.objects):
        if o.type == "MESH" and o.name in a.remove:
            removed.append(o.name)
            bpy.data.objects.remove(o, do_unlink=True)
    meshes, arms = scene_parts()
    if not meshes:
        raise RuntimeError("nothing left after removal")
    rest(arms, True)
    rot = Matrix.Identity(4)
    if a.facing:
        cur = facing(arms[0] if arms else None)
        if cur is None:
            raise RuntimeError("cannot read the model's facing (no foot/toe or head/spine bones); omit --facing")
        want = AXES[a.facing]
        ang = math.atan2(want[1], want[0]) - math.atan2(cur[1], cur[0])
        rot = Matrix.Rotation(ang, 4, "Z")
    tops = [o for o in bpy.context.scene.objects if o.parent is None]
    # Turn and scale a new parent empty, never the armature object itself: a scaled or rotated
    # armature exports its bone-parented children (a hat on the head bone) in the wrong place.
    root = bpy.data.objects.new(a.root_name, None)
    bpy.context.scene.collection.objects.link(root)
    for o in tops:
        mw = o.matrix_world.copy()
        o.parent = root
        o.matrix_parent_inverse = Matrix.Identity(4)
        o.matrix_world = mw
    root.matrix_world = rot
    bpy.context.view_layer.update()
    mn, mx = bounds(meshes)
    s = a.height / (mx.z - mn.z) if a.height else 1.0
    pivot = Vector(((mn.x + mx.x) / 2, (mn.y + mx.y) / 2, mn.z))
    root.matrix_world = Matrix.Scale(s, 4) @ Matrix.Translation(-pivot) @ rot
    bpy.context.view_layer.update()
    rest(arms, False)
    shrunk = []
    if a.tex_max:
        for img in bpy.data.images:
            w, h = img.size
            if max(w, h) > a.tex_max:
                k = a.tex_max / max(w, h)
                img.scale(max(1, int(w * k)), max(1, int(h * k)))
                img.pack()
                shrunk.append(img.name)
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(a.out), export_format="GLB",
                              export_animation_mode="ACTIONS", export_apply=False)
    return {"removed": removed, "scale": round(s, 6), "texturesShrunk": shrunk}


def main():
    ap = argparse.ArgumentParser(prog="pd_glb_qa")
    ap.add_argument("--mode", choices=["inspect", "clean"], required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--out")
    ap.add_argument("--remove", default="")
    ap.add_argument("--height", type=float, default=None)
    ap.add_argument("--facing", choices=sorted(AXES), default=None)
    ap.add_argument("--tex-max", type=int, default=None)
    ap.add_argument("--stills", default=None)
    ap.add_argument("--root-name", default="Root")
    a = ap.parse_args(pd.script_args())
    a.remove = [n for n in a.remove.split(",") if n]
    load(os.path.abspath(a.model))
    if a.mode == "inspect":
        res = inspect()
        if a.stills:
            res["stills"] = stills(a.stills)
        pd.emit({"ok": True, **res})
    else:
        if not a.out:
            raise ValueError("--out is required for clean")
        pd.emit({"ok": True, **clean(a)})


main()
