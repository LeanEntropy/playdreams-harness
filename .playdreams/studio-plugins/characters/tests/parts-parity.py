"""Developer-only no-edit round trip for a trusted, packed Hope revision."""
from pathlib import Path
from tempfile import TemporaryDirectory
from struct import pack, unpack_from, iter_unpack
import json
import sys
import bpy


def read(path):
    blob = path.read_bytes()
    end = 20 + unpack_from("<I", blob, 12)[0]
    return json.loads(blob[20:end]), blob[end+8:]


def write(path, doc, data):
    doc["buffers"][0]["byteLength"] = len(data)
    header = json.dumps(doc, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    path.write_bytes(pack("<4sIII4s", b"glTF", 2, 28+len(header)+len(data),
                          len(header), b"JSON") + header + pack("<I4s", len(data), b"BIN") + data)


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    assert bpy.ops.import_scene.gltf(filepath=str(path), merge_vertices=False) == {"FINISHED"}
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH" and o.find_armature()]
    rig, = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    assert meshes and all(o.find_armature() == rig for o in meshes)
    assert sorted(a.name for a in bpy.data.actions) == sorted(CLIPS)
    return rig, meshes


def tag(source, dest):
    doc, data = read(source)
    attrs = doc["meshes"][0]["primitives"][0]["attributes"]
    count = doc["accessors"][attrs["POSITION"]]["count"]
    assert count < 2**24
    for primitive in doc["meshes"][0]["primitives"]:
        primitive["attributes"]["_CS_VID"] = len(doc["accessors"])
    doc["accessors"].append(dict(bufferView=len(doc["bufferViews"]), componentType=5126,
                                 type="SCALAR", count=count))
    doc["bufferViews"].append(dict(buffer=0, byteOffset=len(data), byteLength=count*4))
    write(dest, doc, data + pack(f"<{count}f", *range(count)))



CLIPS = "idle walk run climb dive turn jump".split()
POSES = [("idle", 90), ("walk", 12), ("run", 6), ("jump", 10), ("climb", 30)]


def triangles(doc, data, prim):
    acc = doc["accessors"][prim["indices"]]
    view = doc["bufferViews"][acc["bufferView"]]
    assert acc["componentType"] == 5123 and not view.get("byteStride")
    start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    return list(iter_unpack("<3H", data[start:start+2*acc["count"]]))


def vertex_ids(obj):
    attr = obj.data.attributes["_CS_VID"]
    assert attr.domain == "POINT"
    values = [v.value for v in attr.data]
    assert all(v == int(v) for v in values)
    return list(map(int, values))


def resolve(obj, lookup):
    ids = vertex_ids(obj)
    return [lookup[tuple(sorted(ids[v] for v in p.vertices))] for p in obj.data.polygons]


def skin_samples(rig, meshes):
    weights = {}
    samples = {}
    for mesh in meshes:
        ids = vertex_ids(mesh)
        for vid, vertex in zip(ids, mesh.data.vertices, strict=True):
            groups = sorted((mesh.vertex_groups[g.group].name, g.weight) for g in vertex.groups)
            assert weights.setdefault(vid, groups) == groups
        for name in CLIPS:
            action = bpy.data.actions[name]
            rig.animation_data.action = action
            bpy.context.scene.frame_set(round(sum(action.frame_range) / 2))
            evaluated = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
            frame = samples.setdefault(name, {})
            for vid, vertex in zip(ids, evaluated.data.vertices, strict=True):
                pos = tuple(evaluated.matrix_world @ vertex.co)
                assert frame.setdefault(vid, pos) == pos
    return weights, samples


def separate(obj, lookup):
    # Three horizontal test bands. No inference about actual garments.
    for _ in range(2):
        obj.data.materials.append(obj.data.materials[0].copy())
    labels = {}
    for p, face in zip(obj.data.polygons, resolve(obj, lookup), strict=True):
        height = (obj.matrix_world @ p.center).z
        labels[face] = p.material_index = int(height > .55) + int(height > 1.12)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.separate(type="MATERIAL")
    bpy.ops.object.mode_set(mode="OBJECT")
    groups = []
    for part in bpy.context.scene.objects:
        if part.type == "MESH" and part.find_armature():
            faces = sorted(resolve(part, lookup))
            assert len({labels[f] for f in faces}) == 1
            groups.append(faces)
    assert len(groups) == 3 and sorted(sum(groups, [])) == list(range(len(lookup)))
    return sorted(groups, key=lambda g: labels[g[0]])


def rewrite(doc, data, groups):
    # Keep original packed attribute streams, including normals and skinning.
    # Only reorder the index stream and change primitive ranges.
    mesh, = doc["meshes"]
    prim = mesh["primitives"][0]
    acc = doc["accessors"][prim["indices"]]
    view = doc["bufferViews"][acc["bufferView"]]
    start = view["byteOffset"]
    payload = bytearray()
    mesh["primitives"] = []
    for i, group in enumerate(groups):
        idx = prim["indices"] if not i else len(doc["accessors"])
        entry = dict(acc, count=len(group)*3, byteOffset=len(payload))
        if i:
            doc["accessors"].append(entry)
        else:
            doc["accessors"][idx] = entry
        mesh["primitives"].append(dict(prim, indices=idx))
        payload.extend(b"".join(pack("<3H", *tri) for tri in group))
    assert len(payload) == view["byteLength"]
    return data[:start] + payload + data[start+len(payload):]


def render(path, root):
    from mathutils import Vector
    rig, (mesh,) = load(path)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 1
    bpy.ops.object.light_add(type="SUN")
    bpy.context.object.rotation_euler = (-.8, .4, 0)
    bpy.context.object.data.energy = 3
    scene.render.resolution_x = scene.render.resolution_y = 384
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (.8, .8, .8)
    bpy.ops.object.camera_add()
    cam = scene.camera = bpy.context.object
    cam.data.type = "ORTHO"
    offset = Vector((2,5,1))
    cam.rotation_euler = (-offset).to_track_quat("-Z","Y").to_euler()
    result = {}
    for name, frame in POSES:
        rig.animation_data.action = bpy.data.actions[name]
        scene.frame_set(frame)
        evaluated = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
        bounds = [evaluated.matrix_world @ Vector(v) for v in evaluated.bound_box]
        cam.location = sum(bounds, Vector()) / 8 + offset
        cam.data.ortho_scale = (bounds[6]-bounds[0]).length * 1.05
        dest = root / f"{name}.png"
        scene.render.filepath = str(dest)
        bpy.ops.render.render(write_still=True)
        image = bpy.data.images.load(str(dest), check_existing=False)
        pixels = image.pixels[:]
        print(name, sum(pixels[3::4]), max(pixels[0::4]), cam.location, cam.data.ortho_scale, flush=True)
        assert sum(pixels[3::4]) > 1500 and max(pixels[0::4]) > .3
        result[name] = bytes(round(x*255) for x in pixels)
    return result


args = list(map(Path, sys.argv[sys.argv.index("--")+1:]))
if len(args) == 3:
    source, merged, root = args
    reference = render(source, root)
    actual = render(merged, root)
    assert reference == actual and len(set(actual.values())) == len(POSES)
    print("PASS: semantic split merged, 5 distinct poses, every RGBA pixel identical")
    sys.exit(0)

source, out = args
with TemporaryDirectory() as temp:
    root = Path(temp)
    tagged, split, merged = [root / f"{s}.glb" for s in ("tagged","split","merged")]
    doc, data = read(source)
    prim, = doc["meshes"][0]["primitives"]
    faces = triangles(doc, data, prim)
    lookup = {tuple(sorted(t)): i for i,t in enumerate(faces)}
    assert len(lookup) == len(faces), "Ambiguous triangle triples"
    tag(source, tagged)
    rig, (obj,) = load(tagged)
    baseline = skin_samples(rig, [obj])
    groups = separate(obj, lookup)
    print("Split faces", list(map(len,groups)), flush=True)
    payload = rewrite(doc, data, [[faces[i] for i in g] for g in groups])
    write(split, doc, payload)
    tag(split, tagged)
    rig, meshes = load(tagged)
    assert skin_samples(rig, meshes) == baseline
    assert sorted(sum([resolve(m, lookup) for m in meshes], [])) == list(range(len(faces)))
    doc, data = read(split)
    parts = doc["meshes"][0]["primitives"]
    assert len(parts) == 3 and all(p["attributes"] == prim["attributes"] for p in parts)
    restored = sorted((t for p in parts for t in triangles(doc,data,p)),
                      key=lambda t: lookup[tuple(sorted(t))])
    del doc["accessors"][-2:]
    payload = rewrite(doc, data, [restored])
    doc["accessors"][prim["indices"]].pop("byteOffset")
    write(merged, doc, payload)
    assert read(merged) == read(source)
    reference = render(source, root)
    actual = render(merged, root)
    assert reference == actual and len(set(actual.values())) == len(POSES)
    out.mkdir(parents=True, exist_ok=True)
    for name in ("idle", "jump"):
        (out / f"merged-{name}.png").write_bytes((root / f"{name}.png").read_bytes())
    print("PASS: 5 distinct poses, every RGBA pixel identical")
