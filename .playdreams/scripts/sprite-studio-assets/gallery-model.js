// 3D models in the Gallery (plan 2026-12-09): the card's media (the browser-rendered thumbnail, or a
// neutral cube until one exists, a "3D" badge and the triangle count once known). Pure markup:
// node:test imports this file; every interpolated value is escaped.
import { esc } from "./ss-common.js";

const API = "/api/art-studio/gallery";
const enc = encodeURIComponent;
export const THUMB_PX = 256;

/** "12.3k", "1.2M"; "" when unknown. */
export function countText(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "";
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${Math.round(n / 100) / 10}k`;
  return `${Math.round(n / 1e5) / 10}M`;
}

const CUBE = `<svg class="g-mcube" viewBox="0 0 24 24" width="44" height="44" aria-hidden="true"><path d="M12 2.5 21 7.5v9L12 21.5 3 16.5v-9z"/><path d="M3 7.5 12 12.5 21 7.5M12 12.5v9"/></svg>`;

const MB = 1024 * 1024;
const bytesText = (n) => (typeof n === "number" ? (n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`) : "");
const row = (k, v) => (v ? `<dt>${esc(k)}</dt><dd>${v}</dd>` : "");
const pair = (t) => {
  const d = countText(t?.drawn);
  const u = countText(t?.unique);
  if (!d && !u) return "";
  return d && u && d !== u ? `${esc(d)} <span class="dim">(${esc(u)} in the file)</span>` : esc(d || u);
};
const INVALID_TEXT = "This file is not a valid glTF 2.0 model, so it cannot be previewed.";

/** The drawer's "Model" facts block (plan 2026-12-09 §5.2); `meta` = the item's `model` field. */
export function modelFactsBlock(meta) {
  if (!meta) return "";
  if (meta.status === "pending") return `<section class="g-mfacts"><h3 class="g-h">Model</h3><p class="g-mmsg-inline">Reading the model…</p></section>`;
  if (meta.status === "invalid") return `<section class="g-mfacts"><h3 class="g-h">Model</h3><p class="g-mmsg-inline bad">${esc(INVALID_TEXT)}</p></section>`;
  const b = meta.boundsM;
  const size = b && b.x != null ? `${b.x} × ${b.y} × ${b.z} m${b.quality === "approx" ? ' <span class="dim">(approx.)</span>' : ""}` : "";
  const anims = Array.isArray(meta.animations) && meta.animations.length
    ? meta.animations.map((a) => `${esc(a.name || "untitled")} <span class="dim">${esc(String(a.durationSec))} s</span>`).join(", ")
    : "";
  const tex = meta.textures ? `${esc(String(meta.textures))}${meta.texturePixels ? ` <span class="dim">(${esc(countText(meta.texturePixels))} px)</span>` : ""}` : "";
  const ext = meta.extensions ?? {};
  const rows = [
    row("Format", esc(String(meta.format ?? "glb").toUpperCase())),
    row("Size", esc(bytesText(meta.bytes))),
    row("Triangles", pair(meta.triangles)),
    row("Vertices", pair(meta.vertices)),
    row("Meshes", meta.meshes ? esc(String(meta.meshes)) : ""),
    row("Materials", meta.materials ? esc(String(meta.materials)) : ""),
    row("Textures", tex),
    row("Animations", anims),
    row("Skins", meta.skins ? `${esc(String(meta.skins))} <span class="dim">(${esc(String(meta.joints ?? 0))} joints)</span>` : ""),
    row("Dimensions", size),
    row("Decoders", ext.decoders?.length ? esc(ext.decoders.join(", ")) : ""),
    row("Unsupported", ext.unsupported?.length ? esc(ext.unsupported.join(", ")) : ""),
  ].join("");
  const notes = [
    meta.status === "partial" ? "Very large file: only part of it was measured." : "",
    meta.externalResources ? "This model points at files outside it, so it cannot be previewed." : "",
    meta.format === "fbx" ? "FBX is view-only: its counts are measured by the viewer, and texture files it names are not loaded." : "",
  ].filter(Boolean).map((t) => `<p class="g-mmsg-inline">${esc(t)}</p>`).join("");
  return `<section class="g-mfacts"><h3 class="g-h">Model</h3><dl class="g-dl g-mdl">${rows}</dl>${notes}</section>`;
}

const mbtn = (name, label, key, pressed) =>
  `<button type="button" class="btn ghost" data-action="studio_set_view" data-mview="${name}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`} title="${esc(label)}${key ? ` (${key})` : ""}">${esc(label)}</button>`;
/** The viewer's toolbar: every button is a studio_set_view patch (model-keys.js), as chat sends. */
export const MODEL_BAR = `<div class="g-mbar" hidden>${mbtn("textures", "Textures", "T", true)}${mbtn("wireframe", "Wireframe", "W", false)}${mbtn("frame", "Reset view", "F")}${mbtn("play", "Play", "Space", false)}${mbtn("thumb", "Set thumbnail from this view")}<button type="button" class="btn ghost" data-local="model-full" title="Full screen (Esc to leave)">Full screen</button></div>`;

/** The drawer's viewer host for one model version; the page mounts the 3D viewer into it. */
export function modelDrawerMedia({ pathId, sha256, rev, thumb } = {}) {
  const attrs = [
    thumb ? ` data-model-thumb="${esc(thumb)}"` : "",
    pathId ? ` data-model-path="${esc(pathId)}"` : "",
    sha256 ? ` data-model-sha="${esc(sha256)}"` : "",
    rev ? ` data-model-rev="${esc(rev)}"` : "",
  ].join("");
  return `<div class="g-preview g-mview"${attrs}><div class="g-mstage"></div><p class="g-mmsg">3D preview</p></div>${MODEL_BAR}`;
}

/** A card's media: the thumbnail over a neutral cube, the "3D" badge, the triangle count. */
export function modelTileMedia(it) {
  const thumb =
    it?.thumb && it.pathId && it.sha256 && it.rev
      ? `<img class="g-mthumb" alt="" loading="lazy" data-src="${esc(`${API}/preview/${enc(it.pathId)}/${enc(it.sha256)}?s=${THUMB_PX}&r=${enc(it.rev)}&t=${enc(it.thumb)}`)}" data-key="m:${esc(it.thumb)}">`
      : "";
  const tris = countText(it?.triangles);
  const count = tris ? `<span class="g-dur" aria-label="${esc(tris)} triangles">${esc(tris)} tris</span>` : "";
  // A card owed a thumbnail names its version for the automatic queue (gallery-model-queue.js).
  const owed =
    !thumb && it?.pathId && it.sha256 && it.rev
      ? ` data-model-path="${esc(it.pathId)}" data-model-sha="${esc(it.sha256)}" data-model-rev="${esc(it.rev)}"`
      : "";
  return `<span class="g-model"${owed} title="3D model" aria-label="3D model">${CUBE}</span>${thumb}<span class="g-3d" aria-hidden="true">3D</span>${count}`;
}
