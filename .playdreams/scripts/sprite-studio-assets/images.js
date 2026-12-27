// Images page entry: the collection grid with its filters and the docked detail panel. The detail is
// the Gallery's NON-modal side panel pattern: docked in the page grid (content | detail | chat), no
// backdrop, no focus trap, the grid stays usable. It shows one of two things: the selected image
// (its preview, which opens full screen, Work on this, its record and lineage, Edit from this) or
// the Create form (images-create.js). Filters and selection live in the studio store (studio-ui.js),
// so the session's studio_filter / studio_select and the page's own controls are the same events;
// the toolbar is the Gallery's (list-toolbar.js). Sort is page-local, kept in the query string like
// the Gallery's. Media needs the token header: every image goes through mediaBlobUrl.
import { mountCreate } from "./images-create.js";
import { listQuery, PAGE_SIZE, renderEmpty, renderFilters, renderGrid, renderImageDetail } from "./images-view.js";
import { countText, sortOf, wireToolbar } from "./list-toolbar.js";
import { apiFetch, dropSkeleton, esc, hydrateImages as hydrate, pageHead, skeletonTiles } from "./ss-common.js";
import "./studio-chat.js";
import { gridStepper, wireLightbox } from "./studio-lightbox.js";
import { workOn } from "./studio-thread.js";
import { IMAGE_FILTER_FACETS, pathFor, uiEvent } from "./studio-reducer.js";
import { studio } from "./studio-ui.js";

const NARROW = "(max-width: 1200px)"; // below this, the detail and the chat sidebar take turns
const root = document.getElementById("ss-root");
root.innerHTML = `${pageHead("Images", "Every image in the studio collection: make one, pick one, look closely.", '<button class="btn" type="button" data-local="panel" id="im-open">Create</button>')}
<div id="im-filter-host"><div class="ss-skel ss-skel-bar"></div></div><div class="g-total" id="im-total"></div>
<div class="g-grid im-grid" id="im-grid">${skeletonTiles()}</div><div class="g-more" id="im-more"></div>
<aside class="g-drawer im-detail" id="im-detail" aria-label="image detail" tabindex="-1"></aside>`;
const $ = (id) => document.getElementById(id);
const grid = $("im-grid");
const detail = $("im-detail");
// Dock the detail beside the content (grid column 2), outside the scrolling content column.
document.querySelector(".app")?.append(detail);
const announce = (open) => window.dispatchEvent(new CustomEvent("ss:panel", { detail: { who: "detail", open } }));
window.addEventListener("ss:panel", (e) => {
  if (e.detail?.who === "chat" && e.detail.open && !detail.hidden && matchMedia(NARROW).matches) fold();
});

const filters = () => studio.get().filters.images;
const select = (ids) => studio.dispatch(uiEvent("studio_select", { ids }));
// The detail preview opens full screen (the one sanctioned overlay, studio-lightbox.js); arrows browse the grid.
const urlOf = (t) => items.find((it) => it.imageId === t.dataset.image)?.url;
wireLightbox(detail, { stepFrom: ".g-preview", step: gridStepper({ grid, tiles: ".im-tile", attr: "image", current: () => studio.get().selection[0], select, urlOf }) });
const bad = (e) => `<div class="callout-bad"><b>${esc(e.code ?? "ERROR")}</b> ${esc(e.message)}</div>`;
let items = [];
let total = 0;
let gen = 0;
let sort = sortOf(new URLSearchParams(location.search).get("sort"));
let mode = "create"; // what the detail panel shows: "create" or "image"
let shown = null; // { item, lineage } while mode is "image"

// The address bar: the store's facets (pathFor) plus the page-local sort, so a view is linkable.
const syncUrl = () => {
  const url = new URL(pathFor(studio.get()), location.origin);
  if (sort !== "newest") url.searchParams.set("sort", sort);
  history.replaceState(null, "", url.pathname + url.search);
};

// ---- the grid: the host filters and sorts, so the grid (and the full-screen arrows) follow it ----
async function load(more = false) {
  const mine = more ? gen : ++gen;
  if (!more) {
    items = [];
    grid.innerHTML = skeletonTiles(); // the layout holds its shape until the page lands
  }
  try {
    const page = await apiFetch(listQuery(filters(), items.length, PAGE_SIZE, sort));
    if (mine !== gen) return;
    if (!more) $("im-filter-host").innerHTML = renderFilters(page.facets, filters(), sort);
    total = page.total;
    items = [...items, ...page.items];
    dropSkeleton(grid);
    grid.insertAdjacentHTML("beforeend", renderGrid(page.items, studio.get().selection));
    hydrate(grid);
    $("im-total").textContent = countText(total, "image");
    const filtered = IMAGE_FILTER_FACETS.some((k) => filters()[k]);
    $("im-more").innerHTML =
      total === 0 ? renderEmpty(filtered) : items.length < total ? `<button class="btn" type="button" id="im-more-btn" data-local="more">Load more</button>` : "";
  } catch (e) {
    if (mine === gen) dropSkeleton(grid);
    if (mine === gen) $("im-more").innerHTML = bad(e);
  }
}

function markSelected() {
  const sel = new Set(studio.get().selection);
  for (const t of grid.querySelectorAll(".im-tile")) t.classList.toggle("sel", sel.has(t.dataset.image));
}

// ---- the detail panel: the selected image ----
function paintImage() {
  detail.innerHTML = renderImageDetail(shown.item, shown.lineage);
  hydrate(detail);
}

async function openImage(id) {
  mode = "image";
  unfold();
  let item = items.find((it) => it.imageId === id) ?? null;
  shown = { item, lineage: null };
  if (item) paintImage();
  else detail.innerHTML = `<p class="screen-sub">loading&hellip;</p>`;
  try {
    // The detail route carries the record (the prompt) the list summary leaves out.
    item = (await apiFetch(`images/${encodeURIComponent(id)}`)).image;
  } catch (e) {
    if (!item) return void (detail.innerHTML = bad(e));
  }
  if (mode !== "image" || studio.get().selection[0] !== id) return;
  shown = { item, lineage: null };
  paintImage();
  const lineage = await apiFetch(`images/${encodeURIComponent(id)}/lineage`).catch(() => false);
  if (mode !== "image" || shown?.item?.imageId !== id) return;
  shown.lineage = lineage;
  paintImage();
}

studio.subscribe((s, prev) => {
  if (IMAGE_FILTER_FACETS.some((k) => s.filters.images[k] !== prev.filters.images[k])) {
    syncUrl();
    load();
  }
  if (s.selection === prev.selection) return;
  markSelected();
  if (s.selection.length === 1) openImage(s.selection[0]);
  else if (mode === "image") fold();
});

root.addEventListener("click", (e) => {
  if (e.target.id === "im-open") return create.show();
  if (e.target.id === "im-more-btn") return load(true);
  const tile = e.target.closest(".im-tile");
  if (!tile) return;
  const [now] = studio.get().selection;
  if (now === tile.dataset.image) openImage(now);
  else select([tile.dataset.image]);
});
wireToolbar(root, "im-filters", {
  filter: (patch) => studio.dispatch(uiEvent("studio_filter", patch)),
  local: (name, value) => {
    if (name !== "sort") return;
    sort = sortOf(value);
    syncUrl();
    load();
  },
});

// ---- the detail panel: open / fold, and Create ----
function fold() {
  if (detail.hidden) return;
  detail.hidden = true;
  document.body.classList.remove("g-detail-open");
  announce(false);
}
function unfold() {
  if (!detail.hidden) return;
  detail.hidden = false;
  document.body.classList.add("g-detail-open");
  announce(true);
}
const create = mountCreate(detail, {
  active: () => mode === "create",
  open: () => {
    mode = "create";
    shown = null;
    unfold();
  },
  made: (ids) => load().then(() => ids.length && select([ids[0]])),
});

detail.addEventListener("click", (e) => {
  const t = e.target;
  if (t.id === "im-close") return mode === "image" ? select([]) : fold();
  const work = t.closest("[data-action=studio_work_on]");
  if (work) return workOn({ image_id: work.dataset.image });
  const subject = shown?.item?.subject;
  if (t.closest("[data-edit]"))
    return create.show({ fromImageId: t.closest("[data-edit]").dataset.edit, ...(subject ? { subject } : {}), size: "original" });
  if (t.closest("[data-create]")) return create.show({ fromImageId: "" });
  if (t.closest("[data-unedit]")) return create.show({ ...create.readForm(), fromImageId: "" });
  const link = t.closest("a[data-image]");
  if (link) {
    e.preventDefault();
    select([link.dataset.image]);
  }
});
document.addEventListener("keydown", (e) => {
  // Esc in the chat composer belongs to the chat (it blurs the box), not to the detail panel.
  if (e.key === "Escape" && mode === "image" && !detail.hidden && !e.target.closest?.(".sc-panel")) select([]);
});

async function start() {
  await create.init();
  const [picked] = studio.get().selection;
  if (picked) openImage(picked);
  else {
    create.first();
    unfold();
  }
  load();
}
start();
