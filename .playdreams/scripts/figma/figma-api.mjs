/**
 * Figma REST access: link parsing plus the four calls the exporters need. `fetch` is injectable so
 * everything runs offline in tests. The token goes only to api.figma.com, never to the image CDN
 * and never into an error message.
 */

export const FIGMA_API = "https://api.figma.com/v1";
const TIMEOUT_MS = 60_000;
const RENDER_BATCH = 50;

// Every editor link is figma.com/<type>/<key>/… . A branch adds /branch/<branchKey>, and the REST
// API takes that branch key wherever it takes a file key.
const LINK_RE =
  /figma\.com\/(?:file|design|proto|board|make|slides|deck|site|buzz)\/([A-Za-z0-9]+)(?:\/branch\/([A-Za-z0-9]+))?/;

/**
 * Accept a Figma link (file, prototype or branch) or a bare file key.
 * @param {string} urlOrKey
 * @returns {{ fileKey: string, nodeId: string | null }}
 */
export function parseFigmaTarget(urlOrKey) {
  const arg = String(urlOrKey).trim();
  if (/^[A-Za-z0-9]+$/.test(arg)) return { fileKey: arg, nodeId: null };
  const link = LINK_RE.exec(arg);
  if (!link) throw new Error("not a Figma file link or file key");
  const raw = /[?&]node-id=([^&#]+)/.exec(arg)?.[1];
  // Links write node ids as 12-34; the REST API wants 12:34.
  const nodeId = raw ? decodeURIComponent(raw).replace(/-/g, ":") : null;
  return { fileKey: link[2] || link[1], nodeId };
}

async function getJson(path, pat, fetchImpl) {
  if (!pat) throw new Error("FIGMA_PAT is required");
  const resp = await fetchImpl(`${FIGMA_API}${path}`, {
    headers: { "X-Figma-Token": pat },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (resp.ok) return resp.json();
  const wait = resp.status === 429 ? resp.headers?.get?.("retry-after") : null;
  const hint =
    resp.status === 429
      ? ` (rate limited${wait ? `, retry after ${wait}s` : ""}; Free and View seats get very few calls)`
      : resp.status === 403
        ? " (the token cannot read this file, or has expired)"
        : "";
  throw new Error(`Figma API ${resp.status}${hint}`);
}

/**
 * One frame's document JSON. `geometry=paths` is what makes Figma return `size` and
 * `relativeTransform`, the only exact source for rotated and flipped layers.
 */
export async function fetchFrame({ fileKey, nodeId, pat }, { fetch = globalThis.fetch } = {}) {
  const ids = encodeURIComponent(nodeId);
  const payload = await getJson(`/files/${fileKey}/nodes?ids=${ids}&geometry=paths`, pat, fetch);
  const doc = payload.nodes?.[nodeId]?.document;
  if (!doc) throw new Error(`node ${nodeId} not found in Figma file ${fileKey}`);
  return doc;
}

/** Top-level frames of the file: [{ id, name, page }]. Used to resolve --frame <name>. */
export async function fetchFrameList({ fileKey, pat }, { fetch = globalThis.fetch } = {}) {
  const payload = await getJson(`/files/${fileKey}?depth=2`, pat, fetch);
  return (payload.document?.children ?? []).flatMap((page) =>
    (page.children ?? []).map(({ id, name }) => ({ id, name, page: page.name })),
  );
}

/** imageRef -> CDN URL, for every image fill stored in the file. */
export async function fetchImageRefs({ fileKey, pat }, { fetch = globalThis.fetch } = {}) {
  const payload = await getJson(`/files/${fileKey}/images`, pat, fetch);
  return payload.meta?.images ?? {};
}

/**
 * nodeId -> URL of a PNG that Figma rendered (null when Figma could not render the node).
 * `bounds: true` keeps the layer's own box; false crops to what is drawn (absoluteRenderBounds).
 */
export async function fetchRenders(
  { fileKey, pat, ids, scale = 2, bounds = false },
  { fetch = globalThis.fetch } = {},
) {
  const out = {};
  for (let i = 0; i < ids.length; i += RENDER_BATCH) {
    const batch = encodeURIComponent(ids.slice(i, i + RENDER_BATCH).join(","));
    const query = `ids=${batch}&format=png&scale=${scale}&use_absolute_bounds=${bounds}`;
    const payload = await getJson(`/images/${fileKey}?${query}`, pat, fetch);
    Object.assign(out, payload.images);
  }
  return out;
}

/** Image bytes from the CDN. Deliberately sent without the token. */
export async function fetchBytes(url, { fetch = globalThis.fetch } = {}) {
  const resp = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!resp.ok) throw new Error(`image download failed (${resp.status})`);
  return Buffer.from(await resp.arrayBuffer());
}
