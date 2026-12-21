"""Resolve all imported corners before any edit. No spatial fallback."""


def resolve(meshes, mapping):
    lookup, vertices, faces, errors = {}, {}, {}, []
    ranges = mapping["ranges"]
    for prim, item in enumerate(ranges):
        start, count, indices = item["firstVertex"], item["count"], item["indices"]
        for i in range(0, len(indices), 3):
            key = tuple(sorted(start + v for v in indices[i:i+3]))
            face = (prim, i // 3)
            if len(key) != 3 or key[0] < start or key[-1] >= start + count:
                errors.append(("invalid", face))
            elif key in lookup:
                errors.append(("duplicate", face, lookup[key]))
            else:
                lookup[key] = face
    for obj in meshes:
        mesh = obj.data
        attr = mesh.attributes.get("_CS_VID")
        if not attr or attr.domain != "POINT" or len(attr.data) != len(mesh.vertices):
            errors.append(("missing vertex IDs", obj.name))
            continue
        ids = [a.value for a in attr.data]
        if any(not 0 <= v < 2**24 or v != int(v) for v in ids):
            errors.append(("invalid vertex IDs", obj.name))
            continue
        for poly in mesh.polygons:
            key = tuple(sorted(int(ids[i]) for i in poly.vertices))
            face = lookup.get(key)
            if face is None or face in faces:
                errors.append(("unmapped" if face is None else "many-to-one", obj.name, poly.index, key))
                continue
            faces[face] = (obj, poly.index)
            prim = face[0]
            for i in poly.vertices:
                vertex = (prim, int(ids[i]) - ranges[prim]["firstVertex"])
                vertices.setdefault(vertex, set()).add((obj, i))
    missing = set(lookup.values()) - faces.keys()
    if errors or missing:
        raise ValueError(f"Face mapping failed: {errors[:12]}, missing {sorted(missing)[:12]}")
    return faces, vertices
