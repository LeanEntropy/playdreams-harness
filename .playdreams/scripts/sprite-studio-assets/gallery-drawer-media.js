// The drawer's media and its per-kind action buttons, split out of gallery-view.js: the preview
// (an image or a clip in the shared clip viewer), "Work on this" and "Open in Sprites". Pure
// markup (node:test imports it); every interpolated value is escaped.
import { modelDrawerMedia } from "./gallery-model.js";
import { videoPlayer } from "./gallery-video.js";
import { esc } from "./ss-common.js";

const API = "/api/art-studio/gallery";
export const artLink = (id) => `<a href="#" class="g-link" data-art="${esc(id)}">${esc(id)}</a>`;

export function preview(rec, meta) {
  const id = esc(rec.artId);
  if (meta?.changed || rec.supersededBy)
    return `<div class="g-preview g-changed"><span>file changed &mdash; see newer version</span>${rec.supersededBy ? ` ${artLink(rec.supersededBy)}` : ""}</div>`;
  if (meta?.missing) return `<div class="g-preview g-changed"><span>file missing on disk</span></div>`;
  // A clip streams through a ticket in the shared clip viewer (gallery-video.js), never fetched whole.
  if (rec.file?.kind === "video")
    return videoPlayer({ pathId: meta?.pathId, sha256: rec.file.sha256, rev: meta?.rev, video: meta?.video, poster: meta?.poster });
  // A model loads in the 3D viewer through a stream ticket (gallery-model.js), never via /file.
  if (rec.file?.kind === "model") return modelDrawerMedia({ pathId: meta?.pathId, sha256: rec.file.sha256, rev: meta?.rev, thumb: meta?.thumb });
  return `<div class="g-preview checker"><img alt="" data-preview="${API}/file/${id}" data-full="${API}/file/${id}" tabindex="0"></div>`;
}

const noEdit = (rec) => rec.file?.kind === "video" || rec.file?.kind === "model";

// "Work on this" for a single image file the drawer can show (not a set, a video, a model or a
// gone file).
// data-work, not data-art: the drawer's data-art links select, this one opens the image's thread.
export function workButton(rec, meta) {
  const one = !Array.isArray(rec.file?.members) || rec.file.members.length === 0;
  if (!one || noEdit(rec) || meta?.missing || meta?.changed || rec.supersededBy) return "";
  return `<button class="btn g-work" type="button" data-action="studio_work_on" data-work="${esc(rec.artId)}">Work on this</button>`;
}

// "Open in Sprites" for a clip, a frame set or a PNG: the Sprites page asks the server which mode it
// lands in (a clip -> a new take, a sheet or frame set -> the sheet editor, a still -> start frame).
export function spritesButton(rec, meta) {
  const p = String(rec.file?.path ?? "").toLowerCase();
  const fits = rec.file?.kind === "set" || /\.(png|mp4|mov|webm)$/.test(p);
  if (!fits || meta?.missing || meta?.changed || rec.supersededBy) return "";
  const label = meta?.spritesMode === "start" ? "Animate in Sprites" : "Open in Sprites"; // a plain still
  return `<a class="btn g-sprites" href="/art-studio?open=${encodeURIComponent(rec.artId)}" data-action="studio_sprites_open">${label}</a>`;
}
