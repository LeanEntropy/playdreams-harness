"""Edit individual bones or add a selected strand, then check the packed result against the original clips."""
import json
import sys
from pathlib import Path
from struct import pack, unpack_from

import bpy
from mathutils import Matrix, Vector, Quaternion
import numpy as np

root = Path(sys.argv[sys.argv.index("--") + 1])


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if bpy.ops.import_scene.gltf(filepath=str(path), merge_vertices=False) != {"FINISHED"}:
        raise ValueError("Import failed")
    rig, = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    mesh, = [o for o in bpy.context.scene.objects if o.type == "MESH" and o.find_armature() == rig]
    return rig, mesh


def sample(rig, mesh, names, clips, extra=()):
    # Bound the transient baseline. Include both endpoints and fractional frames.
    if len(mesh.data.vertices) * len(clips) > 1000000:
        raise ValueError("Pose budget exceeded")
    if sorted(a.name for a in bpy.data.actions) != sorted(clips + list(extra)):
        raise ValueError("Clip mismatch")
    if clips:
        rig.animation_data.use_nla = False
    for name in clips:
        action = bpy.data.actions[name]
        rig.animation_data.action = action
        rig.animation_data.action_slot = action.slots[0]
        for t in np.linspace(*action.frame_range, 9):
            frame = int(np.floor(t))
            bpy.context.scene.frame_set(frame, subframe=float(t-frame))
            bones = np.array([rig.matrix_world @ rig.pose.bones[n].matrix for n in names])
            obj = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
            xyz = np.empty((len(obj.data.vertices), 3), dtype=np.float32)
            obj.data.vertices.foreach_get("co", xyz.ravel())
            matrix = np.array(obj.matrix_world)
            world = xyz @ matrix[:3, :3].T + matrix[:3, 3]
            if not np.isfinite(world).all() or not np.isfinite(bones).all():
                raise ValueError("Nonfinite pose")
            yield bones, world, world.min(axis=0), world.max(axis=0)


source = root / "model.glb"
dest = root / "result.glb"
edit = json.loads((root / "edit.json").read_bytes())
brush = edit["op"] in ("paint", "smooth", "normalize", "filter")
if not brush and edit["op"] not in ("retarget", "rename", "chain", "add", "remove", "reparent", "rest"):
    raise ValueError("Unsupported operation")
blob = source.read_bytes()
end = 20 + unpack_from("<I", blob, 12)[0]
doc = json.loads(blob[20:end])
clips = [a["name"] for a in doc.get("animations", [])]

def write_model(doc, binary):
    header = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    header += b" " * (-len(header) % 4)
    dest.write_bytes(pack("<4sIII4s", b"glTF", 2, 28+len(header)+len(binary),
                          len(header), b"JSON") + header + pack("<I4s", len(binary), b"BIN\0") + binary)


if edit.get("reweight"):
    # Tag the disposable import only. Blender may transform or reorder vertices.
    tagged = json.loads(blob[20:end])
    attrs = tagged["meshes"][0]["primitives"][0]["attributes"]
    count = tagged["accessors"][attrs["POSITION"]]["count"]
    raw = blob[end+8:]
    attrs["_CS_VID"] = len(tagged["accessors"])
    tagged["accessors"].append({"bufferView": len(tagged["bufferViews"]), "componentType": 5126,
                                "type": "SCALAR", "count": count})
    tagged["bufferViews"].append({"buffer": 0, "byteOffset": len(raw), "byteLength": 4*count})
    tagged["buffers"][0]["byteLength"] = len(raw)+4*count
    write_model(tagged, raw + np.arange(count, dtype="<f4").tobytes())
    rig, mesh = load(dest)
    ids = mesh.data.attributes["_CS_VID"].data
    lookup = {int(item.value): i for i, item in enumerate(ids)}
    if len(lookup) != count or len(ids) != count:
        raise ValueError("Vertex mapping changed")
else:
    rig, mesh = load(source)
names = [b.name for b in rig.pose.bones]
if edit["op"] == "remove":
    names.remove(edit["from"])
before = list(sample(rig, mesh, names, clips))

bpy.context.view_layer.objects.active = rig
rig.select_set(True)
bpy.ops.object.mode_set(mode="EDIT")
bones = rig.data.edit_bones
skin = doc["skins"][0]
binary = blob[end+8:]
added = []
if edit["op"] == "retarget":
    # Nod-v1, original CC0-1.0. Source Head has identity rest in glTF space.
    # Convert the source pitch into target local rotations via parent rest.
    node = edit["node"]
    parents = {c: i for i, n in enumerate(doc["nodes"]) for c in n.get("children", [])}

    def rest(i):
        x, y, z, w = doc["nodes"][i].get("rotation", [0, 0, 0, 1])
        return Quaternion((w, x, y, z)).normalized()

    parent = Quaternion()
    index = node
    while index in parents:
        index = parents[index]
        parent = rest(index) @ parent
    axis = parent.inverted() @ Vector((1, 0, 0))
    keys = [(0, 0), (.16, -.04), (.38, .31), (.5, .32), (.78, -.035), (1, 0)]
    rotations = [Quaternion(axis, angle) @ rest(node) for _, angle in keys]
    times = pack("<6f", *(t for t, _ in keys))
    values = b"".join(pack("<4f", q.x, q.y, q.z, q.w) for q in rotations)
    first = len(doc["accessors"])
    for data, kind, bounds in [(times, "SCALAR", {"min": [0], "max": [1]}), (values, "VEC4", {})]:
        doc["accessors"].append({"bufferView": len(doc["bufferViews"]), "type": kind,
                                 "componentType": 5126, "count": len(keys), **bounds})
        doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(data)})
        binary += data
    doc["buffers"][0]["byteLength"] = len(binary)
    doc.setdefault("animations", []).append({"name": edit["clip"], "samplers": [{"input": first, "output": first+1}],
        "channels": [{"sampler": 0, "target": {"path": "rotation", "node": node}}]})
elif edit["op"] == "rename":
    bone = bones[edit["from"]]
    bone.name = edit["to"]
    if bone.name != edit["to"]:
        raise ValueError("Name conflict")
    node, = [doc["nodes"][i] for i in skin["joints"]
             if doc["nodes"][i].get("name") == edit["from"]]
    node["name"] = bone.name
    names[names.index(edit["from"])] = bone.name
elif edit["op"] in ("rest", "reparent"):
    if edit["op"] == "rest":
        nodes = doc["nodes"]
        bone = bones[edit["from"]]
        if not bone.parent:
            raise ValueError("Expected a joint parent")
        for child in bone.children:
            child.use_connect = False
        index, = [i for i in skin["joints"] if nodes[i].get("name") == bone.name]
        if [c["index"] for c in edit["children"]] != nodes[index].get("children", []):
            raise ValueError("Child mismatch")
        for child in edit["children"]:
            nodes[child["index"]].update(child["rest"])
        basis = Matrix.Rotation(np.pi/2, 4, 'X')
        head, tail = [Vector(p) for p in edit["points"]]
        bind = Matrix(np.asarray(edit["bind"]).reshape(4, 4).T)
        bone.use_connect = False
        bone.matrix = basis @ bind.inverted()
        bone.length = (tail-head).length
        if (bone.head-basis @ head).length > 1e-5 or (bone.tail-basis @ tail).length > 1e-5:
            raise ValueError("Rest endpoints mismatch")
        acc = doc["accessors"][skin["inverseBindMatrices"]]
        offset = doc["bufferViews"][acc["bufferView"]].get("byteOffset", 0) + acc.get("byteOffset", 0)
        offset += 64*skin["joints"].index(index)
        binary = binary[:offset] + pack("<16f", *edit["bind"]) + binary[offset+64:]
    else:
        bone, parent = bones[edit["from"]], bones[edit["parent"]]
        if not bone.parent or parent == bone.parent or bone == parent or bone in parent.parent_recursive:
            raise ValueError("Invalid parent")
        bone.use_connect = False
        bone.parent = parent
        nodes = doc["nodes"]
        index, = [i for i in skin["joints"] if nodes[i].get("name") == bone.name]
        target, = [i for i in skin["joints"] if nodes[i].get("name") == bone.parent.name]
        old, = [n for n in nodes if index in n.get("children", [])]
        old["children"].remove(index)
        if not old["children"]:
            del old["children"]
        nodes[target].setdefault("children", []).append(index)
    nodes[index].update(edit["rest"])
    for track in edit["tracks"]:
        sampler = doc["animations"][track["clip"]]["samplers"][track["sampler"]]
        acc = doc["accessors"][sampler["output"]]
        chunk = np.asarray(track["values"], dtype="<f4").tobytes()
        sampler["output"] = len(doc["accessors"])
        doc["accessors"].append({"bufferView": len(doc["bufferViews"]), "type": acc["type"],
                                 "componentType": 5126, "count": acc["count"]})
        doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(chunk)})
        binary += chunk
    doc["buffers"][0]["byteLength"] = len(binary)
elif edit["op"] == "remove":
    bone = bones[edit["from"]]
    if bone.children or not bone.parent:
        raise ValueError("Expected a leaf")
    index, = [i for i in skin["joints"] if doc["nodes"][i].get("name") == bone.name]
    slot = skin["joints"].index(index)
    bones.remove(bone)

    def remap(i):
        if i == index:
            raise ValueError("Referenced joint")
        return i - int(i > index)

    doc["nodes"].pop(index)
    for node in doc["nodes"]:
        if "children" in node:
            children = [remap(i) for i in node.pop("children") if i != index]
            if children:
                node["children"] = children
    for scene in doc["scenes"]:
        if "nodes" in scene:
            scene["nodes"] = list(map(remap, scene["nodes"]))
    for clip in doc.get("animations", []):
        for channel in clip["channels"]:
            target = channel["target"]
            target["node"] = remap(target["node"])
    if "skeleton" in skin:
        skin["skeleton"] = remap(skin["skeleton"])
    skin["joints"].pop(slot)
    skin["joints"] = list(map(remap, skin["joints"]))

    def packed_offset(a):
        return doc["bufferViews"][a["bufferView"]].get("byteOffset", 0) + a.get("byteOffset", 0)

    binary = bytearray(binary)
    attrs = doc["meshes"][0]["primitives"][0]["attributes"]
    stream_info = doc["accessors"][attrs["JOINTS_0"]]
    joints = np.frombuffer(binary, dtype={5121:"u1", 5123:"<u2"}[stream_info["componentType"]],
                           count=stream_info["count"]*4, offset=packed_offset(stream_info))
    if np.any(joints == slot):
        raise ValueError("Joint in use")
    joints[joints > slot] -= 1
    bind = doc["accessors"][skin["inverseBindMatrices"]]
    matrices = np.frombuffer(binary, dtype="<f4", count=bind["count"]*16,
                             offset=packed_offset(bind)).reshape(-1, 16)
    matrices[slot:-1] = matrices[slot+1:].copy()
    bind["count"] -= 1
elif not brush:
    parent = bones[edit["parent"]]
    index, = [i for i in skin["joints"] if doc["nodes"][i].get("name") == parent.name]
    accessor = doc["accessors"][skin["inverseBindMatrices"]]
    view = doc["bufferViews"][accessor["bufferView"]]
    offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    if accessor["count"] != len(skin["joints"]) or accessor["type"] != "MAT4" or accessor["componentType"] != 5126:
        raise ValueError("Expected packed inverse binds")
    binds = binary[offset:offset+64*len(skin["joints"])]
    inverse = Matrix(np.frombuffer(binds, dtype="<f4").reshape(-1, 4, 4)[skin["joints"].index(index)].T)
    # Convert bind-space glTF coordinates to Blender armature space.
    basis = Matrix.Rotation(np.pi/2, 4, 'X')
    points = [basis @ Vector(p) for p in edit["points"]]
    for i, (head, tail) in enumerate(zip(points, points[1:])):
        name = edit["name"] if edit["op"] == "add" else edit["prefix"] + str(i+1)
        bone = bones.new(name)
        if bone.name != name:
            raise ValueError("Name conflict")
        bone.parent = parent
        bone.head, bone.tail = head, tail
        bone.use_connect = i > 0
        world = basis.inverted() @ bone.matrix
        local = inverse @ world
        q = local.to_quaternion().normalized()
        packed = Matrix.LocRotScale(local.translation, q, None)
        if np.max(np.abs(np.array(packed) - np.array(local))) > 1e-4:
            raise ValueError("Scaled or sheared chain parent")
        node = {"name": name, "translation": list(local.translation), "rotation": [q.x, q.y, q.z, q.w]}
        doc["nodes"][index].setdefault("children", []).append(len(doc["nodes"]))
        index = len(doc["nodes"])
        doc["nodes"].append(node)
        skin["joints"].append(index)
        inverse = world.inverted()
        binds += np.asarray(inverse, dtype="<f4").T.tobytes()
        added.append(name)
        parent = bone
    skin["inverseBindMatrices"] = len(doc["accessors"])
    doc["accessors"].append({"bufferView": len(doc["bufferViews"]), "type": "MAT4",
                             "componentType": 5126, "count": len(skin["joints"])})
    doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(binds)})
    binary += binds
    doc["buffers"][0]["byteLength"] = len(binary)
bpy.ops.object.mode_set(mode="OBJECT")

if edit.get("reweight"):
    attrs = doc["meshes"][0]["primitives"][0]["attributes"]

    def stream(name, dtype, size):
        a = doc["accessors"][attrs[name]]
        view = doc["bufferViews"][a["bufferView"]]
        start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
        if view.get("byteStride") or "sparse" in a:
            raise ValueError("Expected packed streams")
        return np.frombuffer(binary, dtype=dtype, count=a["count"]*size, offset=start).reshape(-1, size)

    binary = bytearray(binary)
    kind = doc["accessors"][attrs["JOINTS_0"]]["componentType"]
    joints = stream("JOINTS_0", {5121:"u1", 5123:"<u2"}[kind], 4)
    if doc["accessors"][attrs["WEIGHTS_0"]]["componentType"] != 5126:
        raise ValueError("Expected float weights")
    weights = stream("WEIGHTS_0", "<f4", 4)
    groups = [mesh.vertex_groups.new(name=name) for name in added]
    first = len(skin["joints"]) - len(groups)
    for row in edit["rows"]:
        if brush:
            vid, kept = row
        else:
            vid, left, t, fade = row
            pairs = [(first+left, (1-t)*fade), (first+left+1, t*fade)]
            pairs.extend((int(j), float(w)*(1-fade)) for j, w in zip(joints[vid], weights[vid]))
            kept = sorted(pairs, key=lambda pair: -pair[1])[:4]
        if not 1 <= len(kept) <= 4 or not any(w > 0 for _, w in kept):
            raise ValueError("Invalid influences")
        total = sum(w for _, w in kept)
        idx = lookup[vid]
        vertex = mesh.data.vertices[idx]
        for old in [g.group for g in vertex.groups]:
            mesh.vertex_groups[old].remove([idx])
        joints[vid] = weights[vid] = 0
        for slot, (joint, weight) in enumerate(kept):
            if weight:
                name = doc["nodes"][skin["joints"][joint]]["name"]
                group = mesh.vertex_groups.get(name) or mesh.vertex_groups.new(name=name)
                group.add([idx], weight/total, "REPLACE")
                joints[vid, slot] = joint
                weights[vid, slot] = group.weight(idx)
        if abs(sum(weights[vid])-1) > 1e-6:
            raise ValueError("Invalid strand weights")

if edit.get("reweight") or edit["op"] in ("rest", "reparent"):
    # Lift a skinned mesh out of a static identity wrapper before pose checks.
    # Preserve the joint tree, node indices and every animated transform.
    if len(doc["scenes"]) == 1:
        roots = doc["scenes"][0]["nodes"]
        animated = {c["target"].get("node") for a in doc.get("animations", []) for c in a["channels"]}
        for index in list(roots):
            wrapper = doc["nodes"][index]
            if index in animated or set(wrapper) - {"name", "children"}:
                continue
            children = wrapper.get("children", [])
            for child in list(children):
                if len(children) > 1 and "skin" in doc["nodes"][child]:
                    children.remove(child)
                    roots.append(child)

write_model(doc, binary)
rig, mesh = load(dest)
if sorted(names + added) != sorted(b.name for b in rig.pose.bones):
    raise ValueError("Rig mismatch")
if edit["op"] in ("rest", "reparent"):
    moved = rig.pose.bones[edit["from"]]
    if edit["op"] == "reparent" and moved.parent.name != edit["parent"]:
        raise ValueError("Reimported parent mismatch")
    subtree = {b.name for b in [moved, *moved.children_recursive]}
    descendants = [i for i, name in enumerate(names) if name in subtree and name != moved.name]
    unchanged = [i for i, name in enumerate(names) if name not in subtree]
if brush:
    fixed = np.ones(len(mesh.data.vertices), dtype=bool)
    fixed[[lookup[v] for v, _ in edit["rows"]]] = False
extra = [edit["clip"]] if edit["op"] == "retarget" else []
for baseline, actual in zip(before, sample(rig, mesh, names, clips, extra), strict=True):
    tolerance = 1e-6
    if brush:
        # Edited vertices may move. Bound their displacement by the original model span.
        if np.max(np.linalg.norm(actual[1]-baseline[1], axis=1)) > np.linalg.norm(baseline[3]-baseline[2]):
            raise ValueError("Excessive deformation")
        if fixed.any() and np.max(np.abs(actual[1][fixed]-baseline[1][fixed])) > tolerance:
            raise ValueError("Unselected vertex drift")
        baseline, actual = baseline[:1], actual[:1]
    if edit["op"] in ("rest", "reparent"):
        if np.max(np.abs(baseline[0][unchanged]-actual[0][unchanged])) > tolerance:
            raise ValueError("Unchanged joint drift")
        if edit["op"] == "rest":
            # Include compensated descendants at the same tolerance as reparenting.
            if descendants and np.max(np.abs(baseline[0][descendants]-actual[0][descendants])) > 5e-5:
                raise ValueError("Descendant joint drift")
            baseline, actual = baseline[1:], actual[1:]
        tolerance = 5e-5
    for a, b in zip(baseline, actual, strict=True):
        if a.shape != b.shape or np.max(np.abs(a-b)) > tolerance:
            raise ValueError("Pose drift")
print("PD_RESULT " + json.dumps({"ok": True, "out": "result.glb"}))
