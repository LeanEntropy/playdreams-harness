/**
 * Engine-agnostic Figma front-half: pull a Figma frame via the REST API and
 * flatten it to a canonical UI tree. Shared by the Godot (.tscn) and Unity
 * (UGUI) emitters — each consumes the SAME canonical tree.
 *
 * Ported from the maintainer's earlier Python Figma-to-Godot tool
 * (2026-06-04). Network access is injectable for offline testing.
 */

import { figmaColorToHex } from "./figma-sanitize.mjs";

export const FIGMA_API = "https://api.figma.com/v1";

const _URL_RE = /figma\.com\/(?:file|design|board|make)\/([^/?#]+)/;

/**
 * Accept a full Figma URL or a bare file key.
 * @param {string} urlOrKey
 * @returns {{ fileKey: string, nodeId: string | null }}
 */
export function parseFigmaTarget(urlOrKey) {
  const arg = String(urlOrKey);
  const m = _URL_RE.exec(arg);
  const fileKey = m ? m[1] : arg;
  let nodeId = null;
  if (arg.includes("node-id=")) {
    let raw = null;
    try {
      const url = new URL(arg);
      raw = url.searchParams.get("node-id");
    } catch {
      const qm = /[?&]node-id=([^&#]+)/.exec(arg);
      raw = qm ? decodeURIComponent(qm[1]) : null;
    }
    if (raw) {
      // Figma URLs encode node ids as A-B; the REST API wants A:B.
      nodeId = raw.replace(/-/g, ":");
    }
  }
  return { fileKey, nodeId };
}

/**
 * Fetch a single frame node's document JSON from the Figma REST API.
 * @param {{ fileKey: string, nodeId: string, pat: string }} target
 * @param {{ fetch?: typeof fetch }} [deps] Injectable fetch for offline tests.
 * @returns {Promise<object>} The frame node's `document` JSON.
 */
export async function fetchFrame({ fileKey, nodeId, pat }, deps = {}) {
  const doFetch = deps.fetch || globalThis.fetch;
  if (!doFetch) {
    throw new Error("no fetch implementation available");
  }
  if (!pat) {
    throw new Error("FIGMA_PAT is required");
  }
  const url = `${FIGMA_API}/files/${fileKey}/nodes?ids=${encodeURIComponent(nodeId)}`;
  const resp = await doFetch(url, { headers: { "X-Figma-Token": pat } });
  if (!resp.ok) {
    throw new Error(`Figma API ${resp.status} for node ${nodeId} in file ${fileKey}`);
  }
  const payload = await resp.json();
  const nodes = payload.nodes || {};
  const first = Object.values(nodes)[0];
  if (!first || !first.document) {
    throw new Error(`node ${nodeId} not found in Figma file ${fileKey}`);
  }
  return first.document;
}

/**
 * Fetch the file-level imageRef -> CDN URL map (every image stored in the file).
 * @param {{ fileKey: string, pat: string }} target
 * @param {{ fetch?: typeof fetch }} [deps]
 * @returns {Promise<Record<string, string>>}
 */
export async function fetchImageRefs({ fileKey, pat }, deps = {}) {
  const doFetch = deps.fetch || globalThis.fetch;
  if (!doFetch) {
    throw new Error("no fetch implementation available");
  }
  const url = `${FIGMA_API}/files/${fileKey}/images`;
  const resp = await doFetch(url, { headers: { "X-Figma-Token": pat } });
  if (!resp.ok) {
    throw new Error(`Figma API ${resp.status} fetching image refs for file ${fileKey}`);
  }
  const payload = await resp.json();
  return (payload.meta && payload.meta.images) || {};
}

/** Map a Figma node `type` to a canonical `kind`. */
function classifyKind(node) {
  const t = node.type;
  if (t === "TEXT") {
    return "text";
  }
  const fills = node.fills || [];
  const hasImage = fills.some((f) => f.type === "IMAGE" && f.visible !== false);
  if (hasImage) {
    return "image";
  }
  if (t === "FRAME") {
    return "frame";
  }
  if (t === "GROUP") {
    return "group";
  }
  if (t === "RECTANGLE" || t === "COMPONENT" || t === "INSTANCE") {
    return "rect";
  }
  return "control";
}

/** First visible solid fill -> hex string, or null. */
function solidFillHex(node) {
  const fills = node.fills || [];
  const sf = fills.find((f) => f.type === "SOLID" && f.visible !== false);
  if (!sf) {
    return null;
  }
  const c = sf.color || {};
  const a = sf.opacity ?? c.a ?? 1;
  return figmaColorToHex({ r: c.r ?? 0, g: c.g ?? 0, b: c.b ?? 0, a });
}

/** First visible image fill -> imageRef, or null. */
function imageRef(node) {
  const fills = node.fills || [];
  const f = fills.find((x) => x.type === "IMAGE" && x.visible !== false && x.imageRef);
  return f ? f.imageRef : null;
}

/**
 * Flatten a Figma frame node into an ordered, flat canonical tree. Rects are in
 * LOCAL offsets relative to `frameOrigin` (the frame's top-left). Depth-first,
 * frame first, matching the Python render order.
 *
 * @param {object} figmaNode The root frame node.
 * @param {{ x: number, y: number }} frameOrigin Absolute top-left to subtract.
 * @returns {Array<object>} Flat list of canonical nodes.
 */
export function buildCanonicalTree(figmaNode, frameOrigin) {
  const ox = frameOrigin?.x ?? 0;
  const oy = frameOrigin?.y ?? 0;
  const out = [];

  const walk = (node, parentId) => {
    const box = node.absoluteBoundingBox || { x: ox, y: oy, width: 0, height: 0 };
    const kind = classifyKind(node);
    const entry = {
      id: node.id,
      parentId: parentId ?? null,
      name: node.name || "Node",
      rect: {
        x: box.x - ox,
        y: box.y - oy,
        w: Math.max(0, box.width || 0),
        h: Math.max(0, box.height || 0),
      },
      rotation: node.rotation || 0,
      opacity: node.opacity ?? 1,
      visible: node.visible !== false,
      kind,
    };
    const fill = solidFillHex(node);
    if (fill) {
      entry.fill = fill;
    }
    const ref = imageRef(node);
    if (ref) {
      entry.imageRef = ref;
    }
    if (kind === "text") {
      entry.text = node.characters || "";
      const style = node.style || {};
      entry.fontSize = Math.trunc(style.fontSize || 36);
      entry.fontFamily = (style.fontFamily || "Inter").trim();
      entry.textAlignHorizontal = (style.textAlignHorizontal || "LEFT").toUpperCase();
      entry.textAlignVertical = (style.textAlignVertical || "TOP").toUpperCase();
    }
    if (node.type === "FRAME" && node.clipsContent) {
      entry.clipsContent = true;
    }
    out.push(entry);
    for (const child of node.children || []) {
      walk(child, node.id);
    }
  };

  walk(figmaNode, null);
  return out;
}

/** Collect distinct imageRefs referenced by a canonical tree. */
export function imageRefsInTree(tree) {
  const refs = new Set();
  for (const entry of tree) {
    if (entry.kind === "image" && entry.imageRef) {
      refs.add(entry.imageRef);
    }
  }
  return [...refs];
}
