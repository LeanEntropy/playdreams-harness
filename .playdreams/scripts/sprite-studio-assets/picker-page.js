// The picker workspace controller: the strip, the play order and the focused frame. Markup comes
// from picker-view.js, state from picker-state.js. Later behaviour (playback, save, approval,
// export) registers on page.onUpdate so every state change repaints everything that depends on it.
import { mountClipViewer } from "./clip-viewer.js";
import { clearFrames, holdAt, moveFrame, newPicker, removeAt, selectAll, selectStride, toggleFrame } from "./picker-state.js";
import { renderSequence, renderStrip, renderWorkspace } from "./picker-view.js";
import { apiFetch, hydrateImages, mediaBlobUrl } from "./ss-common.js";
import { uiEvent } from "./studio-reducer.js";

export const $ = (page, sel) => page.root.querySelector(sel);

export function showFocus(page) {
  const frame = page.take.frames[page.focus - 1];
  if (!frame) return;
  $(page, "#focus-n").textContent = String(page.focus);
  const img = $(page, "#focus-img");
  mediaBlobUrl(frame.url).then((u) => {
    img.src = u;
  });
  showOnion(page);
}

// Onion skin: the frame before the focused one, under it. Hidden when off or on frame 1.
function showOnion(page) {
  const img = $(page, "#onion-img");
  const prev = page.take.frames[page.focus - 2];
  const on = Boolean(page.studio?.get().view.onion && prev);
  img.hidden = !on;
  if (on)
    mediaBlobUrl(prev.url).then((u) => {
      img.src = u;
    });
}

// The view controls drive the studio store; the store (also driven by studio_set_view) repaints
// the stage. The subscription ends with the picker.
function bindView(page) {
  const { studio } = page;
  if (!studio) return;
  const set = (args) => studio.dispatch(uiEvent("studio_set_view", args));
  $(page, "#view-zoom").addEventListener("change", (e) => set({ zoom: Number(e.target.value) }));
  $(page, "#view-bg").addEventListener("change", (e) => set({ bg: e.target.value }));
  $(page, "#view-onion").addEventListener("change", (e) => set({ onion: e.target.checked }));
  const paint = ({ view }) => {
    const stage = $(page, "#frame-stage");
    stage.dataset.zoom = String(view.zoom);
    stage.dataset.bg = view.bg;
    stage.classList.toggle("checker", view.bg === "checker");
    $(page, "#view-zoom").value = String(view.zoom);
    $(page, "#view-bg").value = view.bg;
    $(page, "#view-onion").checked = view.onion;
    showOnion(page);
  };
  const off = studio.subscribe((s, prev) => {
    if (page.closed || !page.root.contains($(page, "#frame-stage"))) return off();
    if (s.view !== prev.view) paint(s);
  });
  paint(studio.get());
}

// The source clip is fetched with the session token (a bare <video src> cannot send a header) and
// played from an object URL — the same reason every image goes through mediaBlobUrl. Absent when the
// take has no servable clip, so this is a no-op there.
export function showClip(page) {
  const video = $(page, "#clip-video");
  if (!video) return;
  mountClipViewer(video.closest(".clip-viewer"));
  const url = video.getAttribute("data-clip");
  video.removeAttribute("data-clip");
  mediaBlobUrl(url).then(
    (u) => {
      video.src = u;
      const empty = $(page, "#clip-empty");
      if (empty) empty.hidden = true;
    },
    () => {
      const empty = $(page, "#clip-empty");
      if (empty) empty.textContent = "The source clip failed to load.";
    },
  );
}

// Strip classes are synced in place, so thumbnails never flash.
function syncStrip(page) {
  for (const cell of page.root.querySelectorAll("#strip [data-index]")) {
    const n = Number(cell.dataset.index);
    const pos = page.picker.order.indexOf(n);
    cell.classList.toggle("pick", pos >= 0);
    cell.classList.toggle("mark", n === page.focus);
    cell.querySelector(".pos").textContent = pos >= 0 ? String(pos + 1) : "";
  }
}

/** Every state change goes through here, so nothing on screen disagrees with the state. */
export function update(page, next) {
  page.picker = next;
  syncStrip(page);
  const seq = $(page, "#seq");
  seq.innerHTML = renderSequence({ frames: page.take.frames, order: next.order, focus: page.focus });
  hydrateImages(seq);
  $(page, "#sel-count").textContent = `${next.order.length} in play order`;
  for (const fn of page.onUpdate) fn(page);
}

function bindSelection(page) {
  $(page, "#strip").addEventListener("click", (e) => {
    const cell = e.target.closest("[data-index]");
    if (!cell) return;
    page.focus = Number(cell.dataset.index);
    update(page, toggleFrame(page.picker, page.focus));
    showFocus(page);
  });
  const seq = $(page, "#seq");
  seq.addEventListener("click", (e) => {
    const cell = e.target.closest("[data-pos]");
    if (!cell) return;
    const pos = Number(cell.dataset.pos);
    const tool = e.target.closest("[data-move],[data-hold],[data-remove]");
    if (tool?.dataset.move) return update(page, moveFrame(page.picker, pos, pos + Number(tool.dataset.move)));
    if (tool?.hasAttribute("data-hold")) return update(page, holdAt(page.picker, pos));
    if (tool?.hasAttribute("data-remove")) return update(page, removeAt(page.picker, pos));
    page.focus = page.picker.order[pos];
    update(page, page.picker);
    showFocus(page);
  });
  seq.addEventListener("dragstart", (e) => {
    const cell = e.target.closest("[data-pos]");
    if (cell) e.dataTransfer.setData("text/plain", cell.dataset.pos);
  });
  seq.addEventListener("dragover", (e) => e.preventDefault());
  seq.addEventListener("drop", (e) => {
    e.preventDefault();
    const cell = e.target.closest("[data-pos]");
    const raw = e.dataTransfer.getData("text/plain");
    if (cell && raw !== "") update(page, moveFrame(page.picker, Number(raw), Number(cell.dataset.pos)));
  });
  $(page, "#select-all").addEventListener("click", () => update(page, selectAll(page.picker)));
  $(page, "#clear").addEventListener("click", () => update(page, clearFrames(page.picker)));
  $(page, "#stride-select").addEventListener("click", () => {
    const start = Number.parseInt($(page, "#stride-start").value, 10);
    const skip = Number.parseInt($(page, "#stride-skip").value, 10);
    update(page, selectStride(page.picker, { start, skip }));
  });
}

/** Controllers that extend the workspace; each is `(page) => void` and runs once, before the first paint. */
export const EXTENSIONS = [];

export async function openPicker(root, ids, studio = null) {
  const take = await apiFetch(`frames/${ids.characterId}/${ids.actionId}/${ids.takeId}`);
  const page = { root, take, rev: take.rev, focus: 1, closed: false, onUpdate: [], studio };
  root.innerHTML = renderWorkspace(take);
  page.picker = newPicker({ frameCount: take.frames.length, saved: take.selection });
  page.notice = take.selection?.stale ? "The saved selection was made on an older take of this clip, so it was not restored." : null;
  const strip = $(page, "#strip");
  strip.innerHTML = renderStrip({ frames: take.frames, order: [], focus: page.focus });
  hydrateImages(strip);
  showClip(page);
  bindSelection(page);
  bindView(page);
  for (const extend of EXTENSIONS) extend(page);
  update(page, page.picker);
  showFocus(page);
  return page;
}
