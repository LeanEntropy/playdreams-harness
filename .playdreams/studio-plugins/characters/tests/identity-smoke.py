import json
import sys
from pathlib import Path
import bpy

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "blender"))
from face_identity import resolve

root = Path(sys.argv[-1])
for name in ("original", "coincident", "duplicate"):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    info = json.loads((root / (name + ".json")).read_bytes())
    mapping = info["mapping"]
    bpy.ops.import_scene.gltf(filepath=str(root / (name + ".glb")), merge_vertices=False)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH" and o.find_armature()]
    try:
        faces, vertices = resolve(meshes, mapping)
    except ValueError as error:
        if name != "duplicate" or "duplicate" not in str(error):
            raise
        print("PASS duplicate refused", error)
        continue
    assert name != "duplicate" and len(faces) == mapping["faces"]
    indices = mapping["ranges"][0]["indices"]
    assert set(vertices) == {(0, i) for i in indices}
    if name == "coincident":
        def coords(ref):
            obj, i = faces[ref]
            return sorted(tuple(obj.data.vertices[j].co) for j in obj.data.polygons[i].vertices)
        a, b = (0, 0), (0, info["other"])
        assert faces[a] != faces[b] and coords(a) == coords(b)
    if name == "original":
        for objects, expected in (([], "missing"), (meshes * 2, "many-to-one")):
            try:
                resolve(objects, mapping)
                raise AssertionError("Invalid mapping accepted")
            except ValueError as error:
                assert expected in str(error)
    print("PASS", name, len(faces), "faces", len(vertices), "referenced vertices")
