// The 3D viewer's texture toggle and wireframe (plan 2026-12-09 §4.4). Pure: it touches only the
// scene graph's `traverse`, `isMesh` and `material`, and takes the clay factory as an argument, so
// node:test drives it with plain objects and no WebGL.
//
//   createMaterialSwap(root, makeClay) -> { setTextures(on), setWireframe(on), dispose() }
//     Off: every Mesh / SkinnedMesh / InstancedMesh gets a shared clay material per `side` (an array
//     of the same length for multi-material meshes, so geometry groups line up). On: the original
//     objects come back. Points and Lines keep theirs. Clay is disposed only by dispose().
//     Wireframe applies to the clay set when textures are off, else to the originals (restored).

const meshesOf = (root) => {
  const out = [];
  root?.traverse?.((o) => {
    if (o?.isMesh && o.material) out.push(o);
  });
  return out;
};

export function createMaterialSwap(root, makeClay) {
  const originals = new Map(); // mesh -> material | material[]
  const clays = new Map(); // side -> clay material
  const wireBefore = new Map(); // original material -> its own wireframe flag
  let textures = true;
  let wire = false;

  const clayFor = (side) => {
    const key = side ?? 0;
    if (!clays.has(key)) {
      const c = makeClay(key);
      c.wireframe = wire;
      clays.set(key, c);
    }
    return clays.get(key);
  };

  const eachOriginal = (fn) => {
    for (const m of meshesOf(root)) {
      const mat = originals.get(m) ?? m.material;
      for (const x of Array.isArray(mat) ? mat : [mat]) if (x) fn(x);
    }
  };

  function applyWire() {
    for (const c of clays.values()) c.wireframe = wire;
    eachOriginal((x) => {
      if (!wireBefore.has(x)) wireBefore.set(x, x.wireframe === true);
      x.wireframe = textures ? wire || wireBefore.get(x) : wireBefore.get(x);
    });
  }

  function setTextures(on) {
    textures = on !== false;
    for (const m of meshesOf(root)) {
      if (textures) {
        if (originals.has(m)) m.material = originals.get(m);
        continue;
      }
      if (!originals.has(m)) originals.set(m, m.material);
      const orig = originals.get(m);
      m.material = Array.isArray(orig) ? orig.map((x) => clayFor(x?.side)) : clayFor(orig?.side);
    }
    if (textures) originals.clear();
    applyWire();
    return textures;
  }

  function setWireframe(on) {
    wire = on === true;
    applyWire();
    return wire;
  }

  function dispose() {
    setTextures(true);
    for (const [x, was] of wireBefore) x.wireframe = was;
    wireBefore.clear();
    for (const c of clays.values()) c.dispose?.();
    clays.clear();
  }

  return { setTextures, setWireframe, dispose, state: () => ({ textures, wireframe: wire }) };
}
