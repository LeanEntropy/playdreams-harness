// The Sprites sheet editor (?sheet=<id>): a frame grid of a Gallery sheet or numbered frame set.
// Click a frame to keep or drop it; drag a frame onto another to reorder. Save writes a NEW sheet
// of the kept frames in this order, with lineage to the source (never overwrites it). A sheet that
// records no grid asks for columns and rows first. State helpers and render functions are PURE.
import { apiFetch, esc, hydrateImages, pageHead } from "./ss-common.js";

/** Every frame kept, in sheet order. */
export const newEdit = (frameCount) => ({ items: Array.from({ length: frameCount }, (_, index) => ({ index, keep: true })) });
export const toggleKeep = (s, pos) =>
  pos >= 0 && pos < s.items.length ? { items: s.items.map((it, i) => (i === pos ? { ...it, keep: !it.keep } : it)) } : s;
/** Move the frame at `from` to position `to` (drag and drop). */
export function moveFrame(s, from, to) {
  const n = s.items.length;
  if (!(from >= 0 && from < n && to >= 0 && to < n) || from === to) return s;
  const items = [...s.items];
  const [it] = items.splice(from, 1);
  items.splice(to, 0, it);
  return { items };
}
/** The save body's `keep`: kept frame indices in display order. */
export const keptOrder = (s) => s.items.filter((it) => it.keep).map((it) => it.index);

const gridQuery = (g) => ["columns", "rows", "frames"].filter((k) => g[k]).map((k) => `&${k}=${Number(g[k])}`).join("");
export const frameUrl = (id, index, grid = {}) =>
  `/api/art-studio/open/frame?id=${encodeURIComponent(id)}&index=${Number(index)}${gridQuery(grid)}`;

export function renderGridForm(view) {
  return `<form class="upload" id="se-grid"><span class="dim">${esc(view.source.path)} records no frame grid (${Number(view.width)}x${Number(view.height)} px). How is it cut?</span><label>Columns<input name="columns" data-action="studio_sprites_open" type="number" min="1" max="64" required></label><label>Rows<input name="rows" data-action="studio_sprites_open" type="number" min="1" max="64" required></label><label>Frames<input name="frames" data-action="studio_sprites_open" type="number" min="1" placeholder="all cells"></label><button class="btn primary" type="submit" data-action="studio_sprites_open">Cut</button></form>`;
}

export function renderFrames(id, state, grid) {
  return state.items
    .map(
      (it, pos) =>
        `<button type="button" class="se-frame${it.keep ? "" : " dropped"}" draggable="true" data-pos="${pos}" data-action="studio_sprites_open" aria-pressed="${it.keep}" title="frame ${it.index + 1}: click to ${it.keep ? "drop" : "keep"}, drag to reorder"><img alt="frame ${it.index + 1}" data-src="${esc(frameUrl(id, it.index, grid))}"><span class="se-n">${it.index + 1}</span></button>`,
    )
    .join("");
}

export function renderEditor(id, view, state, grid, fps) {
  const kept = keptOrder(state).length;
  // Where the grid came from, unless the owner typed it (a guess says so).
  const d = view.fromMeta !== false && view.detected?.label ? view.detected : null;
  const from = d ? `<p class="op-found">${esc(d.label)}${d.guessed ? ' <span class="badge warn">guessed: check it</span>' : ""}</p>` : "";
  const sub = `${esc(view.source.path)} &middot; ${view.frames.length} frames. Click to keep or drop, drag to reorder. Saving writes a new sheet; the original is never changed.`;
  return `${pageHead("Edit sheet", sub)}${from}
<div class="upload se-bar"><a class="btn ghost" href="?">All clips</a><button class="btn ghost" type="button" id="se-all" data-action="studio_sprites_open">Keep all</button><button class="btn ghost" type="button" id="se-none" data-action="studio_sprites_open">Drop all</button><label class="se-fps">Playback fps<input id="se-fps" type="number" data-action="studio_sprites_open" min="1" max="120" value="${Number(fps) || 12}"></label><span class="readout" id="se-count">${kept} of ${state.items.length} kept</span><button class="btn primary" type="button" id="se-save" data-action="studio_sprites_open"${kept ? "" : " disabled"}>Save as new sheet</button></div>
<div class="se-grid" id="se-frames">${renderFrames(id, state, grid)}</div><div class="readout" id="se-state"></div>`;
}

/** Mount the editor for catalog id `id` into `root`. `grid` = { columns, rows, frames }, `fps`. */
export async function openSheetEditor(root, id, { grid = {}, fps } = {}) {
  const view = await apiFetch("open/sheet", { method: "POST", body: { id, ...grid } });
  if (view.needsGrid) {
    root.innerHTML = `${pageHead("Edit sheet", "Cut the sheet into frames.")}${renderGridForm(view)}`;
    root.querySelector("#se-grid").addEventListener("submit", (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const g = { columns: Number(f.get("columns")), rows: Number(f.get("rows")), ...(f.get("frames") ? { frames: Number(f.get("frames")) } : {}) };
      openSheetEditor(root, id, { grid: g, fps }).catch((err) => {
        root.insertAdjacentHTML("beforeend", `<div class="callout-bad">${esc(err.message)}</div>`);
      });
    });
    return;
  }
  let state = newEdit(view.frames.length);
  let dragFrom = null;
  const draw = () => {
    root.innerHTML = renderEditor(id, view, state, grid, root.querySelector("#se-fps")?.value ?? fps ?? view.fps);
    hydrateImages(root);
  };
  draw();
  root.onclick = async (e) => {
    const f = e.target.closest?.(".se-frame");
    if (f) {
      state = toggleKeep(state, Number(f.dataset.pos));
      return draw();
    }
    if (e.target.id === "se-all" || e.target.id === "se-none") {
      state = { items: state.items.map((it) => ({ ...it, keep: e.target.id === "se-all" })) };
      return draw();
    }
    if (e.target.id !== "se-save") return;
    e.target.disabled = true;
    const out = root.querySelector("#se-state");
    try {
      const body = { id, keep: keptOrder(state), fps: Number(root.querySelector("#se-fps").value), ...grid };
      const r = await apiFetch("open/sheet/save", { method: "POST", body });
      out.textContent = `saved ${r.path} (${r.frameCount} frames${r.artId ? `, ${r.artId}` : ""})`;
    } catch (err) {
      out.textContent = `save failed: ${err.message}`;
    }
    e.target.disabled = false;
  };
  root.ondragstart = (e) => {
    dragFrom = Number(e.target.closest?.(".se-frame")?.dataset.pos);
  };
  root.ondragover = (e) => e.target.closest?.(".se-frame") && e.preventDefault();
  root.ondrop = (e) => {
    const to = e.target.closest?.(".se-frame");
    if (!to || !Number.isInteger(dragFrom)) return;
    e.preventDefault();
    state = moveFrame(state, dragFrom, Number(to.dataset.pos));
    dragFrom = null;
    draw();
  };
}
