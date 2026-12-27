// The Sprites clip list's toolbar (studio.js mounts it under the upload row): the Gallery's search,
// facet dropdowns, dates with quick ranges and sort (list-toolbar.js, sprites-filter.js). Facets
// live in the studio store, so the session's studio_filter { tab: "sprites" } and these controls are
// the same events; sort is page-local. Both stay in the query string while the list is shown, as
// the Gallery's do. Filtering is in the browser over the list already loaded: no host round trip.
import { renderTakeTiles } from "./list-view.js";
import { sortOf, wireToolbar } from "./list-toolbar.js";
import { clipCount, filterTakes, isFiltered, renderSpriteFilters } from "./sprites-filter.js";
import { hydrateImages } from "./ss-common.js";
import { SPRITE_FILTER_FACETS, uiEvent } from "./studio-reducer.js";
import { studio } from "./studio-ui.js";

// A query naming one of these is another view (picker, workspace, sheet...), not the list.
const ROUTES = ["take", "sprite", "adopt", "sheet", "open"];
let root = null;
let takes = null;
let sort = sortOf(new URLSearchParams(location.search).get("sort"));
const facets = () => studio.get().filters.sprites ?? {};
const listShown = () => {
  const q = new URLSearchParams(location.search);
  return Boolean(root?.querySelector("#sp-tiles")) && !ROUTES.some((k) => q.has(k));
};

function syncUrl() {
  if (!listShown()) return;
  const q = new URLSearchParams(location.search);
  for (const k of [...SPRITE_FILTER_FACETS, "sort"]) q.delete(k);
  for (const k of SPRITE_FILTER_FACETS) if (facets()[k]) q.set(k, facets()[k]);
  if (sort !== "newest") q.set("sort", sort);
  const s = q.toString();
  history.replaceState(null, "", s ? `?${s}` : location.pathname);
}

// `toolbar`: repaint the controls too (not while typing in Search, which would drop its focus).
function paint(toolbar = true) {
  const tiles = root?.querySelector("#sp-tiles");
  if (!tiles || !takes) return;
  const f = facets();
  if (toolbar) root.querySelector("#sp-filter-host").innerHTML = renderSpriteFilters(takes, f, sort);
  const shown = filterTakes(takes, f, sort);
  tiles.innerHTML = shown.length ? renderTakeTiles(shown) : `<p class="screen-sub g-empty">${isFiltered(f) ? "No clip matches these filters." : "No clips yet."}</p>`;
  hydrateImages(tiles);
  root.querySelector("#sp-total").textContent = clipCount(shown.length);
}

let wired = false;
/** Fill the list's toolbar and tiles in `el` (studio.js has just rendered renderTakeList there). */
export function mountTakeList(el, list) {
  root = el;
  takes = Array.isArray(list) ? list : [];
  paint();
  if (wired) return;
  wired = true;
  wireToolbar(el, "sp-filters", {
    filter: (patch) => studio.dispatch(uiEvent("studio_filter", { tab: "sprites", ...patch })),
    local: (name, value) => {
      if (name !== "sort") return;
      sort = sortOf(value);
      syncUrl();
      paint();
    },
  });
  studio.subscribe((s, prev) => {
    const changed = SPRITE_FILTER_FACETS.filter((k) => s.filters.sprites?.[k] !== prev.filters.sprites?.[k]);
    if (!changed.length) return;
    syncUrl();
    paint(changed.some((k) => k !== "text") || document.activeElement?.name !== "text");
  });
}
