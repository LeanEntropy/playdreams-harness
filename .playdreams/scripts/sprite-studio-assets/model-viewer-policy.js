// The 3D viewer's pure checks (plan 2026-12-09 §4.4, steps 9 and 12): preflight budgets, the
// loader URL policy with a .gltf's sidecar rewrite map, and measured counts for a view-only FBX.
// Imports nothing, so it runs under node:test; model-viewer-core.js re-exports all of it.
//
//   preflight(meta, mode) -> { ok: true } | { ok: false, code, text }   mode: "auto" | "manual"
//   urlPolicy(allowed, { maxDataBytes, prefixes, rewrite }) -> { modify(url), refused: string[] }
//   rewriteOf(sidecars) -> Map(uri -> ticket-bound sidecar URL)   (a .gltf's server manifest)
//   measure(root) -> { triangles, vertices }
const MB = 1024 * 1024;
export const LIMITS = Object.freeze({
  auto: { triangles: 1e6, textures: 32, pixels: 64e6, bytes: 256 * MB },
  manual: { triangles: 10e6, textures: 128, pixels: 256e6, bytes: 1024 * MB },
});
const VERTEX_BYTES = 32; // position + normal + uv, floats
const no = (code, text) => ({ ok: false, code, text });

export function preflight(meta, mode = "manual") {
  if (!meta || meta.status === "pending") return no("pending", "Reading the model…");
  if (meta.status === "invalid") return no("invalid", "This file is not a valid glTF 2.0 model.");
  if (meta.status === "partial" && mode === "auto") return no("partial", "Too large to preview automatically.");
  if (meta.externalResources) return no("external", "This model points at files outside it, so it cannot be previewed.");
  if (meta.extensions?.unsupported?.length)
    return no("unsupported", `This model needs ${meta.extensions.unsupported.join(", ")}, which the viewer does not support.`);
  if (meta.noScene) return no("no-scene", "This file has no scene to show.");
  if (meta.format === "fbx") {
    // View-only: no counts before loading, so the file size is the budget.
    if (meta.bytes > LIMITS.manual.bytes / 4) return no("too-big", "This model is too large to preview in the browser.");
    if (mode === "auto" && meta.bytes > LIMITS.auto.bytes / 4) return no("too-big-auto", "Too large to preview automatically.");
    return { ok: true };
  }
  const tris = meta.triangles?.drawn ?? meta.triangles?.unique ?? 0;
  const verts = meta.vertices?.drawn ?? meta.vertices?.unique ?? 0;
  const images = Array.isArray(meta.images) ? meta.images.length : 0;
  const pixels = meta.texturePixels ?? 0;
  const bytes = verts * VERTEX_BYTES + pixels * 4 * 1.33;
  const over = (l) => tris > l.triangles || images > l.textures || pixels > l.pixels || bytes > l.bytes;
  if (over(LIMITS.manual)) return no("too-big", "This model is too large to preview in the browser.");
  if (mode === "auto" && over(LIMITS.auto)) return no("too-big-auto", "Too large to preview automatically.");
  return { ok: true };
}

/** The job's URL modifier: only its own ticket, bounded data: URIs and the loader's own blob: URLs.
 *  `prefixes` (absolute URLs ending in "/") adds the pinned decoder files: a URL passes only when it
 *  and its normalised form both start with one, so ".." or "%2e%2e" cannot climb out of it. */
export function rewriteOf(sidecars) {
  const m = new Map();
  for (const s of Array.isArray(sidecars) ? sidecars : []) {
    if (typeof s?.uri !== "string" || typeof s?.url !== "string") continue;
    m.set(s.uri, s.url);
    try {
      m.set(decodeURI(s.uri), s.url); // the loader may hand over either spelling
    } catch {}
  }
  return m;
}

export function urlPolicy(allowed, { maxDataBytes = 64 * MB, prefixes = [], rewrite = new Map() } = {}) {
  const refused = [];
  const under = (u) => {
    let n;
    try {
      n = new URL(u).href;
    } catch {
      return false;
    }
    return prefixes.some((p) => p.endsWith("/") && u.startsWith(p) && n.startsWith(p));
  };
  const modify = (url) => {
    const u = String(url);
    if (rewrite.has(u)) return rewrite.get(u); // a manifest sidecar: only by its server URL
    if (allowed.has(u) || u.startsWith("blob:") || under(u)) return u;
    if (u.startsWith("data:") && u.length <= maxDataBytes * 1.37 + 256) return u;
    refused.push(u.slice(0, 200));
    return "data:application/octet-stream;base64,";
  };
  return { modify, refused };
}

/** Triangles and vertices of what was loaded (an FBX has no server-side counts). */
export function measure(root) {
  let triangles = 0;
  let vertices = 0;
  root?.traverse?.((o) => {
    const g = o.isMesh ? o.geometry : null;
    const n = g?.attributes?.position?.count ?? 0;
    if (!n) return;
    vertices += n;
    triangles += Math.floor((g.index ? g.index.count : n) / 3);
  });
  return { triangles, vertices };
}
