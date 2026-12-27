"""Audit every mesh of a model (evaluated, modifiers applied) and export it for one engine.

Audit metrics follow scenario-labs/skills skills/dcc/blender/scenario-blender-expert/scripts/
bx_audit.py; the glTF call follows scenario-blender-hard-surface/references/procedures.md P12
(MIT, (c) 2026 Scenario). The export is written to --out; blender-prop.mjs moves it into the
game only when the audit passes. Prints PD_RESULT {ok, audits, export, format}.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True  # no __pycache__ beside the harness's own files

import bmesh  # noqa: E402
import bpy  # noqa: E402

import pd_common as pd  # noqa: E402


def audit(obj, depsgraph):
    ev = obj.evaluated_get(depsgraph)
    me = ev.to_mesh()
    bm = bmesh.new()
    try:
        bm.from_mesh(me)
        faces = bm.faces
        return {
            "object": obj.name,
            "faces": len(faces),
            "tris": sum(len(f.verts) - 2 for f in faces),
            "ngons": sum(1 for f in faces if len(f.verts) > 4),
            # Wire edges (no faces) count as loose, not also as non-manifold.
            "nonManifoldEdges": sum(1 for e in bm.edges
                                    if e.link_faces and not e.is_manifold and not e.is_boundary),
            "boundaryEdges": sum(1 for e in bm.edges if e.is_boundary),
            "looseVerts": sum(1 for v in bm.verts if not v.link_edges),
            "looseEdges": sum(1 for e in bm.edges if not e.link_faces),
            "zeroAreaFaces": sum(1 for f in faces if f.calc_area() < 1e-12),
            "dimensions": [round(d, 4) for d in obj.dimensions],
        }
    finally:
        bm.free()
        ev.to_mesh_clear()


def export(path, fmt):
    if fmt == "glb":
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_apply=True,
                                  export_normals=True, export_yup=True)
    else:
        bpy.ops.export_scene.fbx(filepath=path, object_types={"MESH", "EMPTY", "ARMATURE"},
                                 use_mesh_modifiers=True, apply_scale_options="FBX_SCALE_ALL",
                                 axis_forward="-Z", axis_up="Y", mesh_smooth_type="FACE",
                                 add_leaf_bones=False)


def main():
    ap = argparse.ArgumentParser(prog="pd_prop_export")
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--format", choices=["glb", "fbx"], required=True)
    a = ap.parse_args(pd.script_args())
    objs = pd.load_model(os.path.abspath(a.model))
    if not objs:
        raise RuntimeError(f"no mesh objects in {a.model}")
    depsgraph = bpy.context.evaluated_depsgraph_get()
    audits = [audit(o, depsgraph) for o in objs]
    out = os.path.abspath(a.out)
    export(out, a.format)
    pd.emit({"ok": True, "audits": audits, "export": out, "format": a.format})


main()
