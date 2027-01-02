// Gallery page entry: facets + filter bar, infinite 60-item pages, lazy thumbnails, the detail
// panel and Rescan. The detail is a NON-modal side panel docked in the page grid (between the
// content and the chat sidebar): no backdrop, no focus trap, the grid stays usable. Filter state lives in the query string so a view is linkable. Media needs the
// token header, so every image goes through ss-common's mediaBlobUrl, never a bare src. The
// category/kind/actor/model/text facets and the selected tile live in the studio store
// (studio-ui.js): the controls dispatch to it, the session's studio_filter / studio_select arrive
// as the same events, and one subscriber repaints from it. The unified gallery (versions=1): one
// card per path across every working copy, the version viewer in the drawer (gallery-versions.js).
import {
  facetsQuery,
  listQuery,
  PAGE_SIZE,
  queryFromState,
  quickRange,
  renderDetail,
  renderEmpty,
  renderFilters,
  renderGrid,
  stateFromQuery,
  wireRefInfo,
} from "./gallery-view.js";
import { mountTrashNotice, wireDrawerActions } from "./gallery-drawer-actions.js";
import { rescan, stopScan } from "./gallery-scan-actions.js";
import { importAction, wireImport } from "./gallery-import.js";
import { wireModelQueue } from "./gallery-model-queue.js";
import { modelBusy, wireModels } from "./gallery-model-view.js";
import { wireVideo } from "./gallery-video.js";
import { mountSavesTo } from "./gallery-target.js";
import { createThumbs, createViewer, createWatcher, drawerPaint, showScanStop } from "./gallery-versions.js";
import { PATH_ID_RE, renderAssetDetail } from "./gallery-versions-view.js";
import { mountProjectAssets } from "./project-assets.js";
import { apiFetch, dropSkeleton, esc, hydrateImages, mediaBlobUrl, pageHead, skeletonTiles } from "./ss-common.js";
import "./gallery-record-actions.js"; // the star toggle and Set source, on cards and in the detail
import "./studio-chat.js";
import { gridStepper, wireLightbox } from "./studio-lightbox.js";
import { workOn } from "./studio-thread.js";
import { FILTERS_BY_TAB, PINNED_FACETS, uiEvent } from "./studio-reducer.js";
import { home, studio } from "./studio-ui.js";

const NARROW = "(max-width: 1200px)"; // below this, the detail and the chat sidebar take turns
const root = document.getElementById("ss-root");
// The 3D tab (models) is this page with its kind pinned to model: same groups, stars, sources, trash.
const TAB = home === "models" ? "models" : "gallery";
const PIN = PINNED_FACETS[TAB] ?? {};
const FACETS = FILTERS_BY_TAB[TAB];
let state = { ...stateFromQuery(location.search), ...PIN };
let gen = 0;
let offset = 0;
let total = 0;
let loading = false;

const HEAD = TAB === "models"
  ? pageHead("3D", "Every 3D model in the project (glb, gltf, fbx). Select one to open it in the viewer.")
  : pageHead("Gallery", "Every registered piece of art, where it lives and how it was made.");
root.innerHTML = `${HEAD}
<section class="g-project" id="g-project-assets" hidden aria-label="project assets"></section>
<div id="g-filter-host"><div class="ss-skel ss-skel-bar"></div></div><div class="g-trash" id="g-trash" hidden></div><div class="g-total" id="g-total"></div><div class="g-grid" id="g-grid">${skeletonTiles()}</div>
<div class="g-sentinel" id="g-sentinel"></div><div class="g-more" id="g-more"></div>
<aside class="g-drawer" id="g-drawer" hidden aria-label="art detail" tabindex="-1"></aside>`;
const $ = (id) => document.getElementById(id);
const grid = $("g-grid");
// The project's own section, when its config names a module (project-assets.js).
mountProjectAssets($("g-project-assets"));
const drawer = $("g-drawer");
// The detail preview opens full screen (the one sanctioned overlay, studio-lightbox.js).
// Arrows browse the grid's images (a clip, a model, a changed/missing file or a bare path is skipped).
const fullOf = (t) =>
  PATH_ID_RE.test(t.dataset.art) || /^(video|model)$/.test(t.dataset.kind) || t.matches(".is-changed") || t.querySelector(".g-missing")
    ? null
    : `/api/art-studio/gallery/file/${encodeURIComponent(t.dataset.art)}`;
const step = gridStepper({ grid, tiles: ".g-tile", attr: "art", current: () => studio.get().selection[0], select: (ids) => select(ids), urlOf: fullOf });
wireLightbox(drawer, { stepFrom: ".g-preview", step }); // previews and reference buttons; ref details strips load on open (P2)
wireRefInfo(drawer);
// Dock the detail beside the content (grid column 2), outside the scrolling content column.
document.querySelector(".app")?.append(drawer);
// One side panel at a time on narrow screens: the chat sidebar listens for this (studio-chat-view.js).
const announce = (open) => window.dispatchEvent(new CustomEvent("ss:panel", { detail: { who: "detail", open } }));
window.addEventListener("ss:panel", (e) => {
  if (e.detail?.who === "chat" && e.detail.open && !drawer.hidden && matchMedia(NARROW).matches) unselect();
});

const thumbs = createThumbs();
// "Import to <target>" per version: the tab's edit target only, never the version on screen.
const viewer = createViewer({ paint: drawerPaint(drawer), opts: { versionAction: (v) => importAction(v) } });
wireImport(drawer, viewer);
wireVideo(drawer, viewer); // clips stream in the shared clip viewer, on click only (G6)
wireModels(drawer, viewer); // 3D models load in the drawer's viewer (plan 2026-12-09)
wireModelQueue(grid, { busy: modelBusy }); // model cards owed a thumbnail, when switched on
const trash = mountTrashNotice($("g-trash")); // the trash size above the warn size, Empty trash (D3)
let open = null; // { name, meta } of the drawer's item, for its Delete panel
wireDrawerActions(drawer, { current: () => open, onDeleted: () => (unselect(), reload(), trash.refresh()) });

// ---- paging ----
async function loadPage() {
  if (loading || (offset > 0 && offset >= total)) return;
  loading = true;
  const mine = gen;
  try {
    const page = await apiFetch(listQuery(state, offset, PAGE_SIZE));
    if (mine !== gen) return;
    total = page.total;
    offset += page.items.length;
    dropSkeleton(grid);
    grid.insertAdjacentHTML("beforeend", renderGrid(page.items));
    markSelected();
    for (const img of grid.querySelectorAll("img[data-src]:not([data-q])")) {
      img.setAttribute("data-q", "1");
      thumbs.observe(img);
    }
    $("g-total").textContent = `${total} item${total === 1 ? "" : "s"}`;
    $("g-more").innerHTML = total === 0 ? renderEmpty(state) : offset < total ? "loading more&hellip;" : "";
  } catch (e) {
    if (mine === gen) dropSkeleton(grid);
    if (mine === gen) $("g-more").innerHTML = `<div class="callout-bad"><b>${esc(e.code ?? "ERROR")}</b> ${esc(e.message)}</div>`;
  } finally {
    if (mine === gen) loading = false;
  }
  if (mine === gen && offset < total && nearEnd()) loadPage();
}
const nearEnd = () => $("g-sentinel").getBoundingClientRect().top < innerHeight + 400;
new IntersectionObserver((e) => e[0].isIntersecting && loadPage(), { rootMargin: "400px" }).observe($("g-sentinel"));

// ---- freshness: facets reads the host's background art scan (the poll is marked background, so it
// never halts it). The note says how far the scan is, or why it paused or stopped; Stop scanning
// shows while it runs. Clears on complete; when a rev moves, redraw and re-read the viewer.
const watcher = createWatcher({
  fetchFacets: () => apiFetch("gallery/facets", { background: true }), // never halts the scan
  onStatus: (text, scan) => {
    if ($("g-scan-stop")) $("g-scan-stop").hidden = !showScanStop(scan);
    const status = $("g-status");
    if (status && (text || status.dataset.scan)) status.textContent = text;
    if (status) status.dataset.scan = text ? "1" : "";
  },
  onChange: () => {
    reload();
    viewer.refresh().catch(() => {});
  },
});

async function reload() {
  gen += 1;
  offset = 0;
  total = 0;
  loading = false;
  thumbs.reset();
  grid.innerHTML = skeletonTiles(); // the layout holds its shape until the first page lands
  try {
    const r = await apiFetch(facetsQuery(state)); // counts follow the other filters (G8)
    $("g-filter-host").innerHTML = renderFilters(r.facets, state, r.index, { pinned: PIN });
    mountSavesTo($("g-filter-host").querySelector(".g-end")); // "Saves to: <label> · Change"
    watcher.start(r);
  } catch (e) {
    $("g-filter-host").innerHTML = `<div class="callout-bad"><b>${esc(e.code ?? "ERROR")}</b> ${esc(e.message)}</div>`;
    return;
  }
  loadPage();
}

function setState(next) {
  state = { ...state, ...next, ...PIN };
  const q = queryFromState({ ...state, ...Object.fromEntries(Object.keys(PIN).map((k) => [k, ""])) });
  history.replaceState(null, "", location.pathname + (q ? `?${q}` : ""));
  reload();
}

// ---- filters and selection: through the studio store ----
const filter = (args) => studio.dispatch(uiEvent("studio_filter", args));
const select = (ids) => studio.dispatch(uiEvent("studio_select", { ids }));
function markSelected() {
  const sel = new Set(studio.get().selection);
  for (const t of grid.querySelectorAll(".g-tile")) t.classList.toggle("sel", sel.has(t.dataset.art));
}
studio.subscribe((s, prev) => {
  const [now, was] = [s.filters[TAB], prev.filters[TAB]];
  if (FACETS.some((k) => now[k] !== was[k])) setState({ ...now });
  if (s.selection !== prev.selection) {
    markSelected();
    if (s.selection.length === 1) openDetail(s.selection[0]);
    else closeDetail();
  }
});

root.addEventListener("click", (e) => {
  const chip = e.target.closest(".g-chip");
  // In Progress and older versions exclude each other: older versions is the plain gallery.
  if (chip?.dataset.category === "progress" && state.versions === "all") state = { ...state, versions: "current" };
  if (chip) return filter({ category: chip.dataset.category ?? "" });
  if (e.target.id === "g-rescan") return rescan(e.target, reload);
  if (e.target.id === "g-scan-stop") return stopScan(e.target);
  const range = e.target.closest("[data-range]"); // Today / Yesterday / This week / Clear
  if (range) return filter(quickRange(range.dataset.range)); // the store, as studio_filter's range
  const tile = e.target.closest(".g-tile");
  if (tile) return select([tile.dataset.art]);
});
root.addEventListener("change", (e) => {
  const el = e.target;
  if (!el.closest("#g-filters") || el.name === "text") return;
  if (el.name === "versions") {
    setState({ versions: el.checked ? "all" : "current" });
    if (el.checked && state.category === "progress") filter({ category: "" });
    return;
  }
  if (FACETS.includes(el.name)) return filter({ [el.name]: el.value });
  setState({ [el.name]: el.value });
});
let typing = null;
root.addEventListener("input", (e) => {
  if (e.target.name !== "text") return;
  clearTimeout(typing);
  typing = setTimeout(() => filter({ text: e.target.value }), 300);
});
root.addEventListener("submit", (e) => {
  if (e.target.id === "g-filters") e.preventDefault();
});

// ---- detail drawer ----
function closeDetail() {
  viewer.close();
  if (drawer.hidden) return;
  drawer.hidden = true;
  drawer.innerHTML = "";
  document.body.classList.remove("g-detail-open");
  announce(false);
}

// A card with no registry record (only in a working copy) is selected by its pathId.
async function openAsset(pathId) {
  const asset = await apiFetch(`gallery/asset/${encodeURIComponent(pathId)}`);
  if (drawer.hidden) return;
  drawer.innerHTML = renderAssetDetail(asset);
  viewer.open(pathId, { asset, standalone: true });
}

async function openDetail(artId) {
  if (drawer.hidden) {
    drawer.hidden = false;
    document.body.classList.add("g-detail-open");
    announce(true);
  }
  viewer.close();
  drawer.innerHTML = `<p class="screen-sub">loading&hellip;</p>`;
  try {
    if (PATH_ID_RE.test(artId)) return await openAsset(artId);
    const { record, ...meta } = await apiFetch(`gallery/item/${encodeURIComponent(artId)}`);
    if (drawer.hidden) return;
    const children = Array.isArray(meta.children) ? meta.children.map((c) => c.artId) : undefined;
    drawer.innerHTML = renderDetail(record, { ...meta, children });
    open = { name: String(record.file?.path ?? "").split("/").pop(), meta };
    drawer.querySelector(".g-preview")?.insertAdjacentHTML("afterend", `<div class="g-vhost"></div>`);
    if (meta.pathId) viewer.open(meta.pathId).catch(() => {});
    hydrateImages(drawer);
    const media = drawer.querySelector("[data-preview]");
    if (media)
      mediaBlobUrl(media.getAttribute("data-preview")).then(
        (u) => {
          media.src = u;
        },
        (e) => {
          const box = media.closest(".g-preview");
          if (!box) return;
          box.className = "g-preview g-changed";
          box.innerHTML =
            e?.status === 409 ? "<span>file changed &mdash; see newer version</span>" : "<span>the file could not be loaded</span>";
        },
      );
    drawer.scrollTop = 0;
  } catch (e) {
    drawer.innerHTML = `<div class="callout-bad"><b>${esc(e.code ?? "ERROR")}</b> ${esc(e.message)}</div>`;
  }
}

// Closing the drawer clears the selection; a lineage link selects that piece.
const unselect = () => {
  select([]);
  closeDetail();
};
drawer.addEventListener("click", (e) => {
  if (e.target.id === "g-close") return unselect();
  const ver = e.target.closest("[data-version]");
  if (ver) return viewer.select(ver.dataset.version);
  if (e.target.closest("[data-vcompare]")) return viewer.compare();
  const work = e.target.closest("[data-work]");
  if (work) return workOn({ art_id: work.dataset.work });
  const link = e.target.closest("[data-art]");
  if (link) {
    e.preventDefault();
    return select([link.dataset.art]);
  }
});
document.addEventListener("keydown", (e) => {
  // Esc in the chat composer belongs to the chat (it blurs the box), not to the detail panel.
  if (e.key === "Escape" && !drawer.hidden && !e.target.closest?.(".sc-panel")) unselect();
});
window.addEventListener("popstate", () => {
  state = stateFromQuery(location.search);
  reload();
});
reload();
