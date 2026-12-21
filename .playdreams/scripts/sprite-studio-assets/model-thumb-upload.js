// 3D model thumbnails from the browser (plan 2026-12-09 §6.3): the viewer's current frame, fitted
// into 256 px, encoded as PNG and posted raw to gallery/model-thumb. `create` runs once per version
// after its first load (the server keeps an existing one); `replace` is the artist's "Set
// thumbnail" (button or studio_set_view { thumbnail: "set" }).
//
//   thumbSize(w, h) -> { w, h }   (pure; each side 16..256, aspect kept)
//   captureThumb(viewer) -> Promise<Blob>
//   uploadThumb({ pathId, sha, rev, mode, blob }) -> Promise<{ thumb, adopted }>
//   showOnTile(tileId, blob)  the open item's card shows the new thumbnail at once
import { ApiError, readJsonResponse, session, sessionToken, TOKEN_HEADER } from "./ss-common.js";

export const THUMB_MAX = 256;
const THUMB_MIN = 16;
const enc = encodeURIComponent;

export function thumbSize(w, h) {
  const s = THUMB_MAX / Math.max(1, w, h);
  const fit = (n) => Math.min(THUMB_MAX, Math.max(THUMB_MIN, Math.round(n * s)));
  return { w: fit(w), h: fit(h) };
}

export function captureThumb(viewer) {
  const src = viewer.canvas;
  const { w, h } = thumbSize(src.width, src.height);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  viewer.renderNow(); // WebGL keeps no drawing buffer: render and copy in the same task
  c.getContext("2d").drawImage(src, 0, 0, w, h);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("no PNG"))), "image/png"));
}

export async function uploadThumb({ pathId, sha, rev, deps = "", mode, blob }) {
  await session();
  const res = await fetch(
    `/api/art-studio/gallery/model-thumb/${enc(pathId)}/${enc(sha)}?rev=${enc(rev ?? "")}&deps=${enc(deps ?? "")}&mode=${mode}`,
    {
      method: "POST",
      headers: { [TOKEN_HEADER]: sessionToken(), "Content-Type": "image/png" },
      body: blob,
      cache: "no-store",
    },
  );
  const json = await readJsonResponse(res);
  if (!json.thumb) throw new ApiError(res.status, "BAD_REPLY", "no thumbnail digest in the reply");
  return json;
}

const shown = new Map(); // tile id -> the object URL this module put there
export function showOnTile(tileId, blob) {
  const tile = [...document.querySelectorAll(".g-tile")].find((t) => t.dataset.art === tileId);
  if (!tile) return;
  let img = tile.querySelector("img.g-mthumb");
  if (!img) {
    img = document.createElement("img");
    img.className = "g-mthumb";
    img.alt = "";
    tile.querySelector(".g-model")?.after(img);
  }
  const old = shown.get(tileId);
  const url = URL.createObjectURL(blob);
  img.removeAttribute("data-src");
  img.src = url;
  shown.set(tileId, url);
  if (old) URL.revokeObjectURL(old);
}
