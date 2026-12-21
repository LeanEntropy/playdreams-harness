// Images page entry: the collection grid with its filters and the docked detail panel. The detail is
// the Gallery's NON-modal side panel pattern: docked in the page grid (content | detail | chat), no
// backdrop, no focus trap, the grid stays usable. It shows one of two things: the selected image
// (its preview, which opens full screen, Work on this, its record and lineage, Edit from this) or
// the Create form. Filters and selection live in the studio store (studio-ui.js), so the session's
// studio_filter / studio_select and the page's own controls are the same events. Media needs the
// token header: every image goes through mediaBlobUrl. A paid Generate waits on the EXISTING approval
// card (studio-approval.js, in the docked chat), re-announced as an `ss:approval` window event.
import {
  createBodies,
  listQuery,
  PAGE_SIZE,
  renderDetail,
  renderEmpty,
  renderFilters,
  renderGrid,
  renderImageDetail,
} from "./images-view.js";
import { apiFetch, dropSkeleton, esc, hydrateImages as hydrate, pageHead, sessionToken, skeletonTiles, TOKEN_HEADER } from "./ss-common.js";
import "./studio-chat.js";
import { wireLightbox } from "./studio-lightbox.js";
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
// The detail preview opens full screen (the one sanctioned overlay, studio-lightbox.js).
wireLightbox(detail);
// Dock the detail beside the content (grid column 2), outside the scrolling content column.
document.querySelector(".app")?.append(detail);
const announce = (open) => window.dispatchEvent(new CustomEvent("ss:panel", { detail: { who: "detail", open } }));
window.addEventListener("ss:panel", (e) => {
  if (e.detail?.who === "chat" && e.detail.open && !detail.hidden && matchMedia(NARROW).matches) fold();
});

const filters = () => studio.get().filters.images;
const select = (ids) => studio.dispatch(uiEvent("studio_select", { ids }));
const bad = (e) => `<div class="callout-bad"><b>${esc(e.code ?? "ERROR")}</b> ${esc(e.message)}</div>`;
let items = [];
let total = 0;
let gen = 0;
let mode = "create"; // what the detail panel shows: "create" or "image"
let shown = null; // { item, lineage } while mode is "image"
// ---- the grid ----
async function load(more = false) {
  const mine = more ? gen : ++gen;
  if (!more) {
    items = [];
    grid.innerHTML = skeletonTiles(); // the layout holds its shape until the page lands
  }
  try {
    const page = await apiFetch(listQuery(filters(), items.length, PAGE_SIZE));
    if (mine !== gen) return;
    if (!more) $("im-filter-host").innerHTML = renderFilters(page.facets, filters());
    total = page.total;
    items = [...items, ...page.items];
    dropSkeleton(grid);
    grid.insertAdjacentHTML("beforeend", renderGrid(page.items, studio.get().selection));
    hydrate(grid);
    $("im-total").textContent = `${total} image${total === 1 ? "" : "s"}`;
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
    history.replaceState(null, "", pathFor(s));
    load();
  }
  if (s.selection === prev.selection) return;
  markSelected();
  if (s.selection.length === 1) openImage(s.selection[0]);
  else if (mode === "image") fold();
});

root.addEventListener("click", (e) => {
  if (e.target.id === "im-open") return showCreate();
  if (e.target.id === "im-more-btn") return load(true);
  const tile = e.target.closest(".im-tile");
  if (!tile) return;
  const [now] = studio.get().selection;
  if (now === tile.dataset.image) openImage(now);
  else select([tile.dataset.image]);
});
root.addEventListener("change", (e) => {
  const el = e.target;
  if (el.closest("#im-filters") && el.name !== "text") studio.dispatch(uiEvent("studio_filter", { [el.name]: el.value }));
});
let typing = null;
root.addEventListener("input", (e) => {
  if (e.target.name !== "text" || !e.target.closest("#im-filters")) return;
  clearTimeout(typing);
  typing = setTimeout(() => studio.dispatch(uiEvent("studio_filter", { text: e.target.value })), 300);
});
root.addEventListener("submit", (e) => {
  if (e.target.id === "im-filters") e.preventDefault();
});

// ---- the detail panel: Create ----
let backends = [];
let form = {};
let quote = null;
let status = "";
let pending = null; // { requestId, body, key } while the approval card waits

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
function showCreate(patch = null) {
  if (patch) form = { ...form, ...patch };
  mode = "create";
  shown = null;
  unfold();
  paintDetail();
  requote();
}

const readForm = () => Object.fromEntries(new FormData($("im-create")).entries());
function paintDetail() {
  if (mode === "create") detail.innerHTML = renderDetail({ backends, form, quote, status });
}
function say(text) {
  status = text;
  const el = $("im-status");
  if (el) el.textContent = text;
}

let pricing = null;
function requote() {
  clearTimeout(pricing);
  pricing = setTimeout(async () => {
    const { estimate } = createBodies(form, backends);
    if (!estimate.backend) return;
    try {
      const q = await apiFetch("images/estimate", { method: "POST", body: estimate });
      quote = { usd: q.upperBoundUsd, count: q.count, model: q.model, fit: q.fit ?? null };
    } catch (e) {
      quote = null;
      status = `${e.code ?? "ERROR"}: ${e.message}`;
    }
    paintDetail();
  }, 250);
}

async function postGenerate(body, key, extra = {}) {
  const res = await fetch("/api/art-studio/images/generate", {
    method: "POST",
    headers: { [TOKEN_HEADER]: sessionToken(), "Content-Type": "application/json", "Idempotency-Key": key, ...extra },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return res.json().catch(() => ({ ok: false, code: "BAD_JSON", error: `the studio answered ${res.status}` }));
}

function finished(out) {
  pending = null;
  if (!out.ok) return say(`${out.code ?? "ERROR"}: ${out.error ?? ""}`);
  const ids = out.imageIds ?? [];
  say(`${ids.length} image${ids.length === 1 ? "" : "s"} made`);
  load().then(() => ids.length && select([ids[0]]));
}

async function generate() {
  const { generate: body } = createBodies(form, backends);
  const key = crypto.randomUUID().replace(/-/g, "");
  // A $0 run is the artist's own click (the page key is its approval); anything priced asks the
  // host, whose card appears in the chat for the artist to approve.
  const free = quote && quote.usd === 0 && globalThis.SS_PAGE?.pageKey;
  say("asking the studio…");
  const out = await postGenerate(body, key, free ? { "x-pd-page-key": globalThis.SS_PAGE.pageKey } : {});
  if (out.code === "NEEDS_CONFIRMATION" && typeof out.requestId === "string") {
    pending = { requestId: out.requestId, body, key };
    studio.dispatch(uiEvent("studio_set_view", { chat: true }));
    return say("Approve the quote in the chat to start.");
  }
  finished(out);
}

window.addEventListener("ss:approval", async (e) => {
  const d = e.detail;
  if (!pending || d?.requestId !== pending.requestId) return;
  if (d.state === "approved") {
    say("approved: generating…");
    const { body, key, requestId } = pending;
    finished(await postGenerate(body, key, { "x-pd-approval": requestId }));
  } else if (d.state === "rejected" || d.state === "expired") {
    pending = null;
    say(`the request was ${d.state}`);
  }
});

detail.addEventListener("click", (e) => {
  const t = e.target;
  if (t.id === "im-close") return mode === "image" ? select([]) : fold();
  const work = t.closest("[data-action=studio_work_on]");
  if (work) return workOn({ image_id: work.dataset.image });
  if (t.closest("[data-edit]"))
    return showCreate({ fromImageId: t.closest("[data-edit]").dataset.edit, subject: shown?.item?.subject ?? form.subject, size: "original" });
  if (t.closest("[data-create]")) return showCreate({ fromImageId: "" });
  if (t.closest("[data-unedit]")) return showCreate({ ...readForm(), fromImageId: "" });
  const link = t.closest("a[data-image]");
  if (link) {
    e.preventDefault();
    select([link.dataset.image]);
  }
});
detail.addEventListener("change", (e) => {
  if (!e.target.closest("#im-create")) return;
  form = readForm();
  if (e.target.name === "model") paintDetail();
  requote();
});
detail.addEventListener("input", (e) => {
  if (e.target.closest("#im-create") && e.target.name !== "model") form = readForm();
});
detail.addEventListener("submit", (e) => {
  if (e.target.id !== "im-create") return;
  e.preventDefault();
  form = readForm();
  if (pending) return say("waiting on the approval card in the chat");
  generate().catch((err) => say(err.message));
});
document.addEventListener("keydown", (e) => {
  // Esc in the chat composer belongs to the chat (it blurs the box), not to the detail panel.
  if (e.key === "Escape" && mode === "image" && !detail.hidden && !e.target.closest?.(".sc-panel")) select([]);
});

async function start() {
  try {
    backends = (await apiFetch("images/backends")).backends ?? [];
  } catch (e) {
    status = `${e.code ?? "ERROR"}: ${e.message}`;
  }
  const [picked] = studio.get().selection;
  if (picked) openImage(picked);
  else {
    paintDetail();
    form = $("im-create") ? readForm() : {};
    requote();
    unfold();
  }
  load();
}
start();
