// The scene half of the glTF walk (art-model-walk.mjs): node world matrices, the drawn counts of
// the default scene (`scene ?? 0`, shared with the viewer) and its world-space bounds. Pure.
//
//   sceneWalk(g, perMesh, out)  fills out.triangles.drawn, out.vertices.drawn, out.boundsM,
//     out.noScene; sets out.partial when the visit cap is hit.
export const CAPS = {
  nodes: 100_000,
  accessors: 1_000_000,
  primitives: 200_000,
  visits: 2_000_000,
};
const MAX = Number.MAX_SAFE_INTEGER;
export const sat = (a, b) => Math.min(MAX, a + b);
export const satMul = (a, b) => (a === 0 || b === 0 ? 0 : a > MAX / b ? MAX : a * b);
export const arr = (v) => (Array.isArray(v) ? v : []);
const isIdx = (i, list) => Number.isInteger(i) && i >= 0 && i < list.length;

// Column-major 4x4 helpers.
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  return o;
}
export const finiteList = (v, n) =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));
function localMatrix(node) {
  if (finiteList(node.matrix, 16)) return node.matrix;
  const [tx, ty, tz] = finiteList(node.translation, 3) ? node.translation : [0, 0, 0];
  const [x, y, z, w] = finiteList(node.rotation, 4) ? node.rotation : [0, 0, 0, 1];
  const [sx, sy, sz] = finiteList(node.scale, 3) ? node.scale : [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx,
    2 * (x * y + z * w) * sx,
    2 * (x * z - y * w) * sx,
    0,
    2 * (x * y - z * w) * sy,
    (1 - 2 * (x * x + z * z)) * sy,
    2 * (y * z + x * w) * sy,
    0,
    2 * (x * z + y * w) * sz,
    2 * (y * z - x * w) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

function expand(acc, box, m) {
  for (let c = 0; c < 8; c++) {
    const p = [
      c & 1 ? box.max[0] : box.min[0],
      c & 2 ? box.max[1] : box.min[1],
      c & 4 ? box.max[2] : box.min[2],
    ];
    for (let r = 0; r < 3; r++) {
      const v = m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r];
      acc.min[r] = Math.min(acc.min[r], v);
      acc.max[r] = Math.max(acc.max[r], v);
    }
  }
}

/** The drawn counts and world bounds of scene `scene ?? 0`; partial when a visit cap is hit. */
export function sceneWalk(g, per, out) {
  const scene = g.scenes[g.json.scene ?? 0];
  if (!scene) {
    out.noScene = true;
    return;
  }
  const acc = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  let quality = "exact";
  let visits = 0;
  const stack = arr(scene.nodes).map((i) => [i, IDENTITY]);
  const tris = { drawn: 0 };
  const verts = { drawn: 0 };
  while (stack.length) {
    if (++visits > CAPS.visits) {
      out.partial = "too-many-visits";
      break;
    }
    const [i, parent] = stack.pop();
    const node = g.nodes[i];
    const world = mul(parent, localMatrix(node));
    if (node.mesh !== undefined) {
      const f = per[node.mesh];
      const inst = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
      const instAcc = inst
        ? g.accessors[Object.values(inst).find((x) => isIdx(x, g.accessors))]
        : null;
      const times = instAcc ? instAcc.count : 1;
      tris.drawn = sat(tris.drawn, satMul(f.tris, times));
      verts.drawn = sat(verts.drawn, satMul(f.verts, times));
      if (instAcc) quality = "unavailable";
      else if (f.box) {
        expand(acc, f.box, world);
        if ((f.approx || node.skin !== undefined) && quality === "exact") quality = "approx";
      }
    }
    for (const c of arr(node.children)) stack.push([c, world]);
  }
  out.triangles.drawn = tris.drawn;
  out.vertices.drawn = verts.drawn;
  const has = Number.isFinite(acc.min[0]);
  const size = (k) => Math.round((acc.max[k] - acc.min[k]) * 1e4) / 1e4;
  out.boundsM =
    quality === "unavailable" || !has
      ? { x: null, y: null, z: null, quality: has ? quality : "unavailable" }
      : { x: size(0), y: size(1), z: size(2), quality };
}
