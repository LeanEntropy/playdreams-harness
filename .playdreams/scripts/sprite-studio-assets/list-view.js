// Pure markup for the clip list and page-level errors. Images carry data-src, never src.
import { esc, pageHead } from "./ss-common.js";

const count = (n) => String(Number(n) || 0);
const fpsText = (n) => (Number.isInteger(Number(n)) ? String(Number(n)) : Number(n).toFixed(2));

// A row listTakes could not read is a BROKEN clip, not an absent one: render it as a dead tile
// carrying its error, never as a working link. It has no thumbnail and no take key, so it cannot be
// clicked into the picker (its frames may not be there to show).
function brokenTile(t) {
  const who = t.actionId ? `${esc(t.displayName)} &middot; ${esc(t.actionId)}` : esc(t.displayName);
  return `<div class="tile broken"><div class="art checker"><span class="stage-tag">broken</span></div><div class="cap"><div class="nm">${who}</div><div class="sub2">unreadable &middot; ${esc(t.error)}</div></div></div>`;
}

function clipTile(t) {
  const key = esc(`${t.characterId}/${t.actionId}/${t.takeId}`);
  const fps = t.sourceFps ? ` &middot; ${fpsText(t.sourceFps)} fps` : "";
  return `<a class="tile" href="?take=${key}" data-action="studio_select" data-take="${key}"><div class="art checker"><img alt="" data-src="${esc(t.thumbUrl)}"></div><div class="cap"><div class="nm">${esc(t.displayName)} &middot; ${esc(t.actionId)}</div><div class="sub2">${esc(t.takeId)} &middot; ${count(t.frameCount)} frames${fps}${t.hasSelection ? " &middot; picked" : ""}</div></div></a>`;
}

export function renderUploadForm() {
  const id = (name, label, value) =>
    `<label>${label}<input name="${name}" required pattern="[a-z][a-z0-9-]{0,62}" value="${value}" data-action="studio_sprites_open"></label>`;
  return `<form class="upload" id="upload-form">${id("characterId", "Character", "hero")}${id("actionId", "Action", "walk")}<label>Video<input type="file" id="clip-file" data-action="studio_sprites_open" name="clip" required accept="video/mp4,video/quicktime,video/webm"></label><button class="btn primary" type="submit" data-action="studio_sprites_open">Upload</button><button class="btn" type="button" id="open-gallery" data-action="studio_sprites_open">Open from gallery</button><button class="btn" type="button" id="gen-open" data-local="open-generate">Generate</button><span class="readout" id="upload-state"></span></form>`;
}

export function renderUploadState(status) {
  if (!status) return "";
  if (status.state === "failed") return `<span class="amber">failed: ${esc(status.error)}</span>`;
  if (status.state === "extracting" && status.total)
    return `<span>extracting &middot; raw ${count(status.raw)}/${count(status.total)} &middot; clean ${count(status.clean)}/${count(status.total)}</span>`;
  return `<span>${esc(status.state)}</span>`;
}

// The repo's sprite records (art/sprites/<id>/), listed before the store's clips (plan §11).
function recordTile(r) {
  const fid = r.thumbFrame ? String(r.thumbFrame).split("/").pop().replace(/.png$/, "") : "";
  const thumb = fid ? `<img alt="" data-src="/api/art-studio/sprite/file?path=${encodeURIComponent(r.path)}&amp;frame=${esc(fid)}">` : "";
  return `<a class="tile sprite-record" href="?sprite=${esc(encodeURIComponent(r.path))}" data-local="open-sprite"><div class="art checker">${thumb}</div><div class="cap"><div class="nm">${esc(r.displayName || r.id)}</div><div class="sub2">sprite &middot; ${r.states.map(esc).join(", ")}</div></div></a>`;
}

export function renderSpriteRecords(sprites = []) {
  if (!sprites.length) return "";
  return `<h2 class="sv-list-head">Sprites in the project</h2><div class="tiles sprite-records">${sprites.map(recordTile).join("")}</div>`;
}

/** The clip tiles alone (the toolbar repaints them as its filters change). */
export const renderTakeTiles = (takes) => takes.map((t) => (t.error ? brokenTile(t) : clipTile(t))).join("");

// The upload row, then the toolbar host and count (sprites-list.js fills them), then the clips.
export function renderTakeList(takes) {
  if (takes.length === 0) return `${pageHead("Sprites", "No clips yet.")}${renderUploadForm()}`;
  return `${pageHead("Sprites", "Pick a clip, then pick its frames.")}${renderUploadForm()}<div id="sp-filter-host"></div><div class="g-total" id="sp-total"></div><div class="tiles" id="sp-tiles">${renderTakeTiles(takes)}</div>`;
}

export function renderError(err) {
  const hint = err?.code === "BAD_TOKEN" ? " Open the studio from the link the studio server printed; this tab has no session token." : "";
  return `<div class="callout-bad"><b>${esc(err?.code ?? "ERROR")}</b> ${esc(err?.message)}${hint}</div>`;
}
