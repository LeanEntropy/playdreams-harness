// Sprite Studio's page entry: the clip list, or the picker for ?take=<character>/<action>/<take>.
// The shell's bootstrap has already moved the token into sessionStorage and kept the query.
// Opening a clip is a studio_select of its take key, through the studio store (studio-ui.js), so a
// tile click and the session's studio_select open the picker the same way.
//
// "Open from gallery" (open-picker.js) and "Open in Sprites" (the Gallery/Images detail, or a
// session's studio_sprites_open) land here by query: ?sheet=<id> opens the sheet editor,
// ?upload=<uploadId> follows a queued clip import, ?start=<id> / ?end=<id> open Generate with that
// frame, ?sprite=<record path> opens the sprite workspace, ?adopt=<id> the adopt form, and
// ?open=<id> asks the server which of those modes the item belongs to (plan 2026-11-20 §6.5). A clip
// opens the sprite editor at once (§6.6): ?sprite=<path>&pending=<action> shows its extraction there.
import { renderError, renderSpriteRecords, renderTakeList, renderUploadState } from "./list-view.js";
import "./picker-play.js";
import "./picker-actions.js";
import "./picker-clean.js";
import "./picker-seam.js";
import "./picker-window.js";
import "./studio-chat.js";
import { loadValues, openGalleryPicker, renderLoadForm } from "./open-picker.js";
import { openGenerate } from "./picker-generate.js";
import { openPicker } from "./picker-page.js";
import { parseTakeKey } from "./picker-view.js";
import { openSheetEditor } from "./sheet-edit.js";
import { mountTakeList } from "./sprites-list.js";
import { openAdoptForm } from "./sprite-adopt.js";
import { openSpriteView } from "./sprite-view.js";
import { openPendingState, startClipState } from "./sprite-view-clip.js";
import { apiFetch, hydrateImages, readJsonResponse, sessionToken, TOKEN_HEADER } from "./ss-common.js";
import { uiEvent } from "./studio-reducer.js";
import { studio } from "./studio-ui.js";

const root = document.getElementById("ss-root");
let current = null;

// Sprite records (the repo) first, then the store's clips.
async function showList() {
  const [{ takes }, records] = await Promise.all([apiFetch("takes"), apiFetch("sprite/list").catch(() => ({ sprites: [] }))]);
  root.innerHTML = renderSpriteRecords(records.sprites) + renderTakeList(takes);
  hydrateImages(root);
  mountTakeList(root, takes); // the toolbar: search, facets, dates and sort over the clips
}

const go = (query) => {
  history.pushState(null, "", query);
  return route();
};

const formIds = () => {
  const form = document.getElementById("upload-form");
  return {
    characterId: form?.querySelector('[name="characterId"]')?.value,
    actionId: form?.querySelector('[name="actionId"]')?.value,
  };
};
const showState = (s) => {
  const state = document.getElementById("upload-state");
  if (state) state.innerHTML = renderUploadState(s);
};

/** Poll a queued import (upload or gallery clip) until it lands, then open its take. */
async function followUpload(uploadId) {
  for (;;) {
    const s = await apiFetch(`upload/${encodeURIComponent(uploadId)}`);
    showState(s);
    if (s.state === "done") {
      history.pushState(null, "", `?take=${s.characterId}/${s.actionId}/${s.takeId}`);
      return route();
    }
    if (s.state === "failed") return;
    await new Promise((r) => setTimeout(r, 800));
  }
}

// The in/out an over-long clip needs, asked in an in-page modal (never a strip, never a scroll).
function askRange(id, sampling) {
  const host = document.createElement("div");
  host.innerHTML = `<div class="gen-scrim" id="clip-range"><div class="gen-modal op-modal" role="dialog" aria-modal="true" aria-label="Choose in and out">${renderLoadForm({ id, kind: "clip", name: id }, { sampling })}</div></div>`;
  const scrim = host.firstElementChild;
  document.body.appendChild(scrim);
  scrim.addEventListener("click", (e) => (e.target === scrim || e.target.id === "op-back") && scrim.remove());
  scrim.addEventListener("submit", (e) => {
    e.preventDefault();
    scrim.remove();
    openClip(id, loadValues(new FormData(e.target)));
  });
}

/** A gallery clip opens the sprite editor at once: a new sprite named after it gains its state. */
async function openClip(id, values = {}) {
  try {
    const out = await startClipState(null, id, values);
    const q = new URLSearchParams({ sprite: out.jsonRel, pending: out.actionId, c: out.characterId, state: out.state });
    return go(`?${q}`);
  } catch (err) {
    if (err.code === "CLIP_TOO_LONG") return askRange(id, err.details?.sampling);
    showState({ state: "failed", error: err.message });
  }
}

const sheetQuery = (id, v = {}) => {
  const q = new URLSearchParams({ sheet: id });
  for (const k of ["columns", "rows", "frames", "fps"]) if (v[k]) q.set(k, String(v[k]));
  return `?${q}`;
};

function pickFromGallery() {
  openGalleryPicker({
    accept: "motion",
    onPick: (it, v) => {
      if (it.kind === "clip") {
        openClip(it.id, v);
        return true;
      }
      history.pushState(null, "", sheetQuery(it.id, v));
      route();
      return true;
    },
  });
}

async function routeOpen(q) {
  const id = q.get("open");
  const out = await apiFetch(`open/mode?id=${encodeURIComponent(id)}`);
  const { mode } = out;
  if (mode === "sprite") {
    history.replaceState(null, "", `?sprite=${encodeURIComponent(out.jsonRel)}&from=${encodeURIComponent(id)}`);
    return route();
  }
  if (mode === "adopt") {
    history.replaceState(null, "", `?adopt=${encodeURIComponent(id)}`);
    return route();
  }
  if (mode === "sheet") {
    history.replaceState(null, "", sheetQuery(id));
    return route();
  }
  if (mode === "clip") {
    history.replaceState(null, "", "?");
    return openClip(id);
  }
  await showList();
  if (mode === "start") return openGenerate({ ...formIds(), frames: { start: { id, name: id } } });
}

async function route() {
  if (current) current.closed = true;
  current = null;
  root.onclick = null; // the sprite workspace and the adopt form wire their own
  root.onsubmit = null;
  const q = new URLSearchParams(location.search);
  const ids = parseTakeKey(q.get("take"));
  try {
    if (ids) current = await openPicker(root, ids, studio);
    else if (q.get("sprite") && q.get("pending"))
      await openPendingState(root, q.get("sprite"), { characterId: q.get("c"), actionId: q.get("pending"), state: q.get("state") ?? q.get("pending") });
    else if (q.get("sprite")) await openSpriteView(root, q.get("sprite"), { fromId: q.get("from") });
    else if (q.get("adopt")) await openAdoptForm(root, q.get("adopt"), { onSaved: (path) => go(`?sprite=${encodeURIComponent(path)}&from=${encodeURIComponent(q.get("adopt"))}`) });
    else if (q.get("sheet")) {
      const grid = Object.fromEntries(["columns", "rows", "frames"].filter((k) => q.get(k)).map((k) => [k, Number(q.get(k))]));
      await openSheetEditor(root, q.get("sheet"), { grid, fps: q.get("fps") ? Number(q.get("fps")) : undefined });
    } else if (q.get("open")) await routeOpen(q);
    else {
      await showList();
      if (q.get("upload")) followUpload(q.get("upload"));
      for (const role of ["start", "end"])
        if (q.get(role)) openGenerate({ ...formIds(), frames: { [role]: { id: q.get(role), name: q.get(role) } } });
    }
  } catch (e) {
    root.innerHTML = renderError(e);
  }
}

root.addEventListener("click", (e) => {
  if (e.target.id === "gen-open") return openGenerate(formIds());
  if (e.target.id === "open-gallery") return pickFromGallery();
  const tile = e.target.closest("[data-take]");
  if (!tile) return;
  e.preventDefault();
  studio.dispatch(uiEvent("studio_select", { ids: [tile.dataset.take] }));
});
studio.subscribe((s, prev) => {
  if (s.selection === prev.selection || s.selection.length !== 1) return;
  const key = s.selection[0];
  if (!parseTakeKey(key) || new URLSearchParams(location.search).get("take") === key) return;
  history.pushState(null, "", `?take=${key}`);
  route();
});
root.addEventListener("submit", async (e) => {
  if (e.target.id !== "upload-form") return;
  e.preventDefault();
  const form = new FormData(e.target);
  const file = form.get("clip");
  try {
    const res = await fetch(`/api/art-studio/upload/${form.get("characterId")}/${form.get("actionId")}`, {
      method: "POST",
      headers: { [TOKEN_HEADER]: sessionToken(), "Content-Type": file.type || "video/mp4" },
      body: file,
    });
    const { uploadId } = await readJsonResponse(res);
    await followUpload(uploadId);
  } catch (err) {
    showState({ state: "failed", error: err.message });
  }
});
window.addEventListener("popstate", route);
route();
