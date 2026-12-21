// The glTF 2.0 JSON walk behind a 3D model's facts (plan 2026-12-09 §5.1). Pure: no I/O, so the
// GLB reader (art-model-meta.mjs) and the .gltf path share it, and node:test drives it directly.
//
//   walkGltf(json, { imageDims }) -> facts
//     status "ok" | "partial" (a work cap hit: the facts gathered so far) | "invalid" (a broken
//     index, a node with two parents, a bad count; `invalid` says which). Never throws.
//   imageDims[i] = { w, h } | null: image i's header dimensions, read by the caller.
//   Every file-authored string is returned under `untrusted`, truncated.
import { arr, CAPS, finiteList, sat, satMul, sceneWalk } from "./art-model-scene.mjs";

export { CAPS };

const NAMES = 50;
const NAME_LEN = 120;
const cut = (s) => (typeof s === "string" ? s.slice(0, NAME_LEN) : null);
const isIdx = (i, list) => Number.isInteger(i) && i >= 0 && i < list.length;
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

const DECODERS = {
  KHR_draco_mesh_compression: "draco",
  EXT_meshopt_compression: "meshopt",
  KHR_meshopt_compression: "meshopt",
  KHR_texture_basisu: "ktx2",
};
// What the viewer's glTF loader handles; a REQUIRED extension outside this set is "unsupported".
const SUPPORTED = new Set([
  ...Object.keys(DECODERS),
  "KHR_mesh_quantization",
  "KHR_texture_transform",
  "KHR_lights_punctual",
  "KHR_materials_unlit",
  "KHR_materials_emissive_strength",
  "KHR_materials_clearcoat",
  "KHR_materials_ior",
  "KHR_materials_sheen",
  "KHR_materials_specular",
  "KHR_materials_transmission",
  "KHR_materials_volume",
  "KHR_materials_iridescence",
  "KHR_materials_anisotropy",
  "KHR_materials_dispersion",
  "EXT_texture_webp",
  "EXT_texture_avif",
  "EXT_mesh_gpu_instancing",
]);

class Invalid extends Error {}
const bad = (why) => {
  throw new Invalid(why);
};

function triCount(mode, n) {
  const m = mode ?? 4;
  if (m === 4) return Math.floor(n / 3);
  if (m === 5 || m === 6) return Math.max(0, n - 2);
  return 0;
}

function validate(g) {
  const { nodes, meshes, accessors, bufferViews, buffers, scenes } = g;
  for (const a of accessors) {
    if (!isCount(a?.count)) bad("accessor-count");
    if (a.bufferView !== undefined && !isIdx(a.bufferView, bufferViews)) bad("accessor-bufferView");
    for (const k of ["min", "max"])
      if (a[k] !== undefined && !(Array.isArray(a[k]) && a[k].every(Number.isFinite)))
        bad(`accessor-${k}`);
  }
  for (const v of bufferViews) if (!isIdx(v?.buffer, buffers)) bad("bufferView-buffer");
  for (const m of meshes)
    for (const p of arr(m?.primitives)) {
      if (!p || typeof p.attributes !== "object" || p.attributes === null)
        bad("primitive-attributes");
      for (const i of Object.values(p.attributes))
        if (!isIdx(i, accessors)) bad("primitive-attribute");
      if (p.indices !== undefined && !isIdx(p.indices, accessors)) bad("primitive-indices");
    }
  const parents = new Uint8Array(nodes.length);
  for (const n of nodes) {
    if (n?.mesh !== undefined && !isIdx(n.mesh, meshes)) bad("node-mesh");
    for (const c of arr(n?.children)) {
      if (!isIdx(c, nodes)) bad("node-child");
      if (parents[c]++) bad("node-two-parents");
    }
  }
  for (const s of scenes)
    for (const r of arr(s?.nodes)) if (!isIdx(r, nodes) || parents[r]) bad("scene-node");
}

/** Per-mesh unique triangles/vertices, positions bounds and flags. */
function meshFacts(g) {
  return g.meshes.map((m) => {
    let tris = 0;
    let verts = 0;
    let box = null;
    let approx = false;
    for (const p of arr(m.primitives)) {
      const pos = g.accessors[p.attributes.POSITION];
      const n = p.indices !== undefined ? g.accessors[p.indices].count : (pos?.count ?? 0);
      tris = sat(tris, triCount(p.mode, n));
      verts = sat(verts, pos?.count ?? 0);
      if (Array.isArray(p.targets) && p.targets.length) approx = true;
      if (pos?.normalized || (pos?.componentType && pos.componentType !== 5126)) approx = true;
      if (finiteList(pos?.min, 3) && finiteList(pos?.max, 3)) {
        box ??= { min: [...pos.min], max: [...pos.max] };
        for (let i = 0; i < 3; i++) {
          box.min[i] = Math.min(box.min[i], pos.min[i]);
          box.max[i] = Math.max(box.max[i], pos.max[i]);
        }
      }
    }
    return { tris, verts, box, approx };
  });
}

function imagesOf(g, imageDims) {
  let pixels = 0;
  let external = false;
  const list = arr(g.json.images).map((im, i) => {
    const uri = typeof im?.uri === "string" ? im.uri : null;
    const source = uri ? (uri.startsWith("data:") ? "data" : "external") : "embedded";
    if (source === "external") external = true;
    const mime = cut(im?.mimeType ?? (source === "data" ? uri.slice(5, uri.indexOf(";")) : null));
    const d = imageDims[i] ?? null;
    if (d) pixels = sat(pixels, satMul(d.w, d.h));
    return { source, mime, w: d?.w ?? null, h: d?.h ?? null };
  });
  for (const b of g.buffers)
    if (typeof b?.uri === "string" && !b.uri.startsWith("data:")) external = true;
  return { list, pixels, external };
}

function animationsOf(g) {
  return arr(g.json.animations).map((a) => {
    let dur = 0;
    for (const s of arr(a?.samplers)) {
      const mx = isIdx(s?.input, g.accessors) ? g.accessors[s.input].max?.[0] : null;
      if (typeof mx === "number" && Number.isFinite(mx)) dur = Math.max(dur, mx);
    }
    return { name: cut(a?.name), durationSec: Math.round(dur * 1000) / 1000 };
  });
}

function untrustedOf(json) {
  const names = [];
  for (const k of ["nodes", "meshes", "materials", "animations"])
    for (const x of arr(json[k])) {
      if (names.length >= NAMES) break;
      if (typeof x?.name === "string" && x.name) names.push(cut(x.name));
    }
  return { generator: cut(json.asset?.generator), copyright: cut(json.asset?.copyright), names };
}

export function walkGltf(json, { imageDims = [] } = {}) {
  if (!json || typeof json !== "object" || Array.isArray(json))
    return { status: "invalid", invalid: "not-an-object" };
  if (!/^2\.\d+$/.test(String(json.asset?.version ?? "")))
    return { status: "invalid", invalid: "asset-version" };
  const g = { json };
  for (const k of [
    "nodes",
    "meshes",
    "accessors",
    "bufferViews",
    "buffers",
    "scenes",
    "materials",
    "textures",
  ])
    g[k] = arr(json[k]);
  const out = { status: "ok" };
  if (g.nodes.length > CAPS.nodes) out.partial = "too-many-nodes";
  else if (g.accessors.length > CAPS.accessors) out.partial = "too-many-accessors";
  else if (g.meshes.reduce((n, m) => n + arr(m?.primitives).length, 0) > CAPS.primitives)
    out.partial = "too-many-primitives";
  const used = arr(json.extensionsUsed)
    .filter((x) => typeof x === "string")
    .map(cut);
  const required = arr(json.extensionsRequired)
    .filter((x) => typeof x === "string")
    .map(cut);
  const decoders = [...new Set([...used, ...required].map((x) => DECODERS[x]).filter(Boolean))];
  const images = imagesOf(g, imageDims);
  Object.assign(out, {
    meshes: g.meshes.length,
    materials: g.materials.length,
    textures: g.textures.length,
    images: images.list.slice(0, 128),
    texturePixels: images.pixels,
    externalResources: images.external,
    skins: arr(json.skins).length,
    joints: arr(json.skins).reduce((n, s) => sat(n, arr(s?.joints).length), 0),
    extensions: {
      used,
      required,
      decoders,
      unsupported: required.filter((x) => !SUPPORTED.has(x)),
    },
    untrusted: untrustedOf(json),
  });
  if (out.partial) return { ...out, status: "partial" };
  try {
    validate(g);
  } catch (e) {
    if (e instanceof Invalid)
      return { status: "invalid", invalid: e.message, untrusted: out.untrusted };
    throw e;
  }
  const per = meshFacts(g);
  out.triangles = { drawn: null, unique: per.reduce((n, f) => sat(n, f.tris), 0) };
  out.vertices = { drawn: null, unique: per.reduce((n, f) => sat(n, f.verts), 0) };
  out.morphTargets = g.meshes.reduce(
    (n, m) =>
      sat(
        n,
        arr(m?.primitives).reduce((k, p) => Math.max(k, arr(p.targets).length), 0),
      ),
    0,
  );
  out.animations = animationsOf(g).slice(0, NAMES);
  sceneWalk(g, per, out);
  if (out.partial) out.status = "partial";
  return out;
}
