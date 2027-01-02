/** Collects the pictures a plan needs: image fills, layers rendered by Figma, locally baked boxes. */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { sniffImage } from "../sprite-studio-upload-limits.mjs";
import { fetchBytes, fetchImageRefs, fetchRenders } from "./figma-api.mjs";
import { bakeBox, nineSlice } from "./figma-bake.mjs";

/** File extension from the bytes. Figma stores fills as uploaded, so a fill is often a JPEG. */
export function imageExt(buf) {
  const known = sniffImage(buf);
  if (known) return known === "jpeg" ? "jpg" : known;
  if (buf.subarray(0, 4).toString("latin1") === "GIF8") return "gif";
  if (buf.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
}

/**
 * @param {Map<string, object>} assets From planTree.
 * @param {{ dir: string, exts: string[], fileKey: string, pat: string, say: Function }} ctx
 *   dir: absolute asset folder; exts: formats the engine imports; say(how, what) reports a problem.
 * @returns {Promise<{ names: Map<string, string>, files: Array<{ path, data }> }>}
 *   names: asset key -> file name. A picture that could not be fetched has no entry.
 */
export async function collectAssets(assets, { dir, exts, fileKey, pat, say }, deps = {}) {
  const names = new Map();
  const files = [];
  const add = (key, name, data) => {
    names.set(key, name);
    files.push({ path: join(dir, name), data });
  };
  const onDisk = (base) => exts.map((e) => `${base}.${e}`).find((n) => existsSync(join(dir, n)));

  const fills = [];
  const renders = [];
  for (const [key, asset] of assets) {
    if (asset.kind === "box" || asset.kind === "slice") {
      const baked = asset.kind === "box" ? bakeBox(asset.spec) : nineSlice(asset.spec);
      Object.assign(asset, { border: baked.border, scale: baked.scale });
      add(key, `${asset.name}.png`, baked.png);
      continue;
    }
    // An imageRef is a content hash, so a file already here is the same picture (or a retouch).
    const have = onDisk(asset.name);
    if (have && (asset.kind === "fill" || !pat)) {
      names.set(key, have);
      if (asset.kind === "render") say("approximated", `reused the earlier picture ${have}`);
    } else (asset.kind === "fill" ? fills : renders).push([key, asset]);
  }
  if (!fills.length && !renders.length) return { names, files };
  if (!pat) throw new Error("FIGMA_PAT not set: this screen has pictures to download from Figma");

  const urls = new Map();
  if (fills.length) {
    const all = await fetchImageRefs({ fileKey, pat }, deps);
    for (const [key, asset] of fills) urls.set(key, all[asset.ref]);
  }
  for (const bounds of [true, false]) {
    const batch = renders.filter(([, a]) => a.bounds === bounds);
    if (!batch.length) continue;
    const got = await fetchRenders({ fileKey, pat, ids: batch.map(([, a]) => a.id), bounds }, deps);
    for (const [key, asset] of batch) urls.set(key, got[asset.id]);
  }
  for (const [key, asset] of [...fills, ...renders]) {
    const what = asset.kind === "fill" ? `image fill ${asset.ref}` : `picture of ${asset.id}`;
    if (!urls.get(key)) {
      say("dropped", `${what}: Figma returned no image`);
      continue;
    }
    try {
      const data = await fetchBytes(urls.get(key), deps);
      const ext = imageExt(data);
      if (exts.includes(ext)) add(key, `${asset.name}.${ext}`, data);
      else say("dropped", `${what}: ${ext ?? "unknown"} format, not importable by this engine`);
    } catch (err) {
      say("dropped", `${what}: ${err.message}`);
    }
  }
  return { names, files };
}
