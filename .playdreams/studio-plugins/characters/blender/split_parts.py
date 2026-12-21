"""Open cuts only. Preserve packed skin, atlas and animation streams verbatim."""
from pathlib import Path
from struct import pack, unpack_from
import json
import sys
import bpy

root = Path(sys.argv[sys.argv.index("--") + 1])
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from face_identity import resolve


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if bpy.ops.import_scene.gltf(filepath=str(path), merge_vertices=False) != {"FINISHED"}:
        raise ValueError("Import failed")
    rig, = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    return rig, meshes(rig)


def meshes(rig):
    parts = [o for o in bpy.context.scene.objects if o.type == "MESH" and o.find_armature()]
    if not parts or any(o.find_armature() != rig for o in parts):
        raise ValueError("Expected shared skeleton")
    return parts


def samples(rig, parts):
    result = {}
    for part in parts:
        ids = [int(v.value) for v in part.data.attributes["_CS_VID"].data]
        for action in bpy.data.actions:
            rig.animation_data.action = action
            bpy.context.scene.frame_set(round(sum(action.frame_range) / 2))
            evaluated = part.evaluated_get(bpy.context.evaluated_depsgraph_get())
            frame = result.setdefault(action.name, {})
            for vid, v in zip(ids, evaluated.data.vertices, strict=True):
                pos = tuple(evaluated.matrix_world @ v.co)
                if frame.setdefault(vid, pos) != pos:
                    raise ValueError("Separated seam moved")
    return result


def write(path, doc, data):
    header = json.dumps(doc, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    with path.open("xb") as out:
        out.write(pack("<4sIII4s", b"glTF", 2, 28+len(header)+len(data),
                       len(header), b"JSON") + header + pack("<I4s", len(data), b"BIN") + data)


params = json.loads((root / "parts.json").read_bytes())
mapping, labels, names = params["mapping"], params["labels"], params["names"]
codes = sorted(set(labels))
rig, (obj,) = load(root / "model.glb")
faces, _ = resolve([obj], mapping)
before = samples(rig, [obj])
for code in codes[1:]:
    obj.data.materials.append(obj.data.materials[0].copy())
for (_, face), (_, poly) in faces.items():
    obj.data.polygons[poly].material_index = codes.index(labels[face])
bpy.ops.object.select_all(action="DESELECT")
obj.select_set(True)
bpy.context.view_layer.objects.active = obj
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.separate(type="MATERIAL")
bpy.ops.object.mode_set(mode="OBJECT")
parts = meshes(rig)
resolved, _ = resolve(parts, mapping)
groups = {}
for part in parts:
    group = sorted(face for (_, face), (owner, _) in resolved.items() if owner == part)
    code, = {labels[i] for i in group}
    part.name = names[code]
    groups[code] = group
if len(parts) != len(codes) or sorted(groups) != codes:
    raise ValueError("Incomplete separation")

# The temporary tagged mesh is the last mesh added by tagForBlender.
blob = (root / "model.glb").read_bytes()
end = 20 + unpack_from("<I", blob, 12)[0]
doc, data = json.loads(blob[20:end]), bytearray(blob[end+8:])
mesh = doc["meshes"].pop()
doc["meshes"][0] = mesh
next(n for n in doc["nodes"] if "mesh" in n)["mesh"] = 0
prim, = mesh["primitives"]
acc = doc["accessors"][prim["indices"]]
start = doc["bufferViews"][acc["bufferView"]].get("byteOffset", 0)
original = data[start:start+6*len(labels)]
mesh["primitives"] = []
offset = 0
for code in codes:
    group = groups[code]
    idx = prim["indices"] if not offset else len(doc["accessors"])
    if offset:
        doc["accessors"].append(None)
    doc["accessors"][idx] = dict(acc, count=3*len(group), byteOffset=offset)
    mesh["primitives"].append(dict(prim, indices=idx, extras=dict(element=names[code])))
    payload = b"".join(original[6*i:6*i+6] for i in group)
    data[start+offset:start+offset+len(payload)] = payload
    offset += len(payload)
probe = root / "probe.glb"
write(probe, doc, data)
rig, parts = load(probe)
resolve(parts, mapping)
if samples(rig, parts) != before:
    raise ValueError("Clip samples changed")

# Remove the appended ID stream and shift new accessor IDs down by one.
del prim["attributes"]["_CS_VID"]
del doc["accessors"][params["accessors"]]
for p in mesh["primitives"][1:]:
    p["indices"] -= 1
del data[doc["bufferViews"].pop()["byteOffset"]:]
doc["buffers"][0]["byteLength"] = params["length"]
write(root / "result.glb", doc, data)
print("PD_RESULT " + json.dumps({"ok": True, "out": "result.glb"}))
