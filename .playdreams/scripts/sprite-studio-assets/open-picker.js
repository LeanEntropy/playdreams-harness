// "Open from gallery": a searchable picker over the Gallery (the art registry, which already
// rescans the project's art) and, for stills, the Images collection. Show and Where filters,
// Rescan, one flat grid of tiles whose cards show the detected grid and its source; a tap opens
// the load form PRE-FILLED by GET open/detect (columns/rows/frames and playback fps for a sheet or
// numbered frame set, extract fps for a clip), so the owner only confirms. The page only ever sends the
// catalog id; the server resolves every path (sprite-studio-open.mjs). Render functions are PURE.
import { apiFetch, esc, hydrateImages } from "./ss-common.js";

export const SHOW = {
  motion: { label: "Clips, sheets & frame sets", kinds: ["clip", "sheet", "sequence"] },
  clip: { label: "Clips", kinds: ["clip"] },
  sheet: { label: "Sheets", kinds: ["sheet"] },
  sequence: { label: "Numbered frame sets", kinds: ["sequence"] },
  image: { label: "Images", kinds: ["image"] },
};
// The Gallery's four categories (pickCatalog `where`): All, In Game, Marketing, In Progress.
export const WHERE = { "": "All", game: "In Game", marketing: "Marketing", progress: "In Progress" };
const KIND_LABEL = { clip: "clip", sheet: "sheet", sequence: "numbered frames", image: "image" };
// The Show options an action offers: Sprites opens motion, a start/end slot opens stills.
export const showsFor = (accept) => (accept === "image" ? ["image"] : ["motion", "clip", "sheet", "sequence"]);
const MAX_TILES = 400;

// The card's second line: the detected grid with its provenance, else the size.
function meta(it) {
  if (it.grid?.label) return it.grid.label;
  if (it.frameCount) return `${it.frameCount} frames`;
  return it.w ? `${Number(it.w)}x${Number(it.h)}` : "";
}

export function renderTile(it) {
  const art = it.thumb ? `<img alt="" loading="lazy" data-src="${esc(it.thumb)}">` : `<span class="badge info">${esc(KIND_LABEL[it.kind])}</span>`;
  return `<a class="tile op-tile" href="#" data-op-id="${esc(it.id)}" data-op-kind="${esc(it.kind)}" title="${esc(it.path ?? it.id)}"><div class="art checker">${art}</div><div class="cap"><div class="nm">${esc(it.name)}</div><div class="sub2"><span class="badge info">${esc(KIND_LABEL[it.kind])}</span> ${esc(meta(it))}</div></div></a>`;
}

/** One flat grid of tiles (no folder grouping), capped; the search narrows it. */
export function renderTiles(items) {
  if (!items.length) return `<p class="screen-sub">Nothing matches.</p>`;
  const more = items.length > MAX_TILES ? `<p class="hint-sm">Showing ${MAX_TILES} of ${items.length}; narrow the search.</p>` : "";
  return `<div class="tiles op-tiles">${items.slice(0, MAX_TILES).map(renderTile).join("")}</div>${more}`;
}

/**
 * The load form for one picked item, PRE-FILLED from the detection (`det`, GET open/detect): the
 * owner only confirms. Its provenance line names the source; a guess says so; other sources that
 * disagree are listed; with nothing found the grid fields are empty for manual entry.
 */
export function renderLoadForm(it, det = {}) {
  const num = (name, label, value, hint, max = 512, step = "1", min = "1") =>
    `<label class="gen-field">${label}<input name="${name}" type="number" min="${min}" max="${max}" step="${step}" data-action="studio_sprites_open" value="${esc(value ?? "")}" placeholder="${esc(hint)}"></label>`;
  let fields = "";
  const s = det.sampling ?? {};
  if (it.kind === "clip")
    fields = `${num("inSec", "In (s)", s.inSec ?? 0, "0", 86400, "0.001", "0")}${num("outSec", "Out (s)", s.outSec, "clip end", 86400, "0.001", "0")}${num("sampledFps", "Sampled fps", s.fps ?? det.fps, "clip's own", 60)}`;
  else if (it.kind === "sheet") fields = `${num("columns", "Columns", det.columns, det.manual ? "required" : "from its source", 64)}${num("rows", "Rows", det.rows, det.manual ? "required" : "from its source", 64)}${num("frames", "Frames", det.frames, "all cells")}${num("fps", "Playback fps", det.fps ?? 12, "12", 120)}`;
  else if (it.kind === "sequence") fields = num("fps", "Playback fps", det.fps ?? 12, "12", 120);
  const verb = it.kind === "clip" ? "Open in the editor" : it.kind === "image" ? "Use this image" : "Edit frames";
  const tag = det.guessed ? ` <span class="badge warn">guessed: check it</span>` : "";
  const long = s.overLong ? `${Number(s.frames)} frames at ${Number(s.fps)} fps is more than 1024: choose in/out or a lower rate. ` : "";
  const found = det.label || long ? `<p class="op-found${det.manual || long ? " amber" : ""}">${esc(long)}${esc(det.label ?? "")}${tag}</p>` : "";
  const others = det.others?.length ? `<p class="hint-sm">Other sources disagree: ${det.others.map(esc).join("; ")}</p>` : "";
  return `<form class="op-load" id="op-load" data-op-id="${esc(it.id)}" data-op-kind="${esc(it.kind)}"><div class="op-load-head"><b>${esc(it.name)}</b> <span class="dim">${esc(it.path ?? it.id)}</span></div>${found}${others}<div class="gen-grid">${fields}</div><div class="gen-foot"><button class="btn" type="button" id="op-back" data-local="back">Back</button><button class="btn primary" type="submit" data-action="studio_sprites_open">${verb}</button></div></form>`;
}

/** A clip's native sampling (as the server's nativeSampling): rate capped at 60, over 1024 frames? */
export function clipSampling(det = {}) {
  const fps = Number(det.fps);
  if (!(fps > 0)) return { overLong: false };
  const rate = Math.min(60, fps);
  const frames = Number(det.durationSec) > 0 ? Math.round(det.durationSec * rate) : Number(det.frames) > 0 ? Math.round((det.frames * rate) / fps) : null;
  const overLong = frames !== null && frames > 1024;
  return { fps: rate, frames, overLong, inSec: 0, outSec: overLong ? Math.round((1023 / rate) * 1000) / 1000 : null };
}

/**
 * What a tap does (plan 2026-11-20 rule 11): "open" at once, or "modal" when the item genuinely needs
 * input first — a sheet whose grid is guessed or missing, a clip over 1024 frames at its own rate.
 */
export function tapPlan(it, det = {}) {
  if (it.kind === "sheet" && (det.manual || det.guessed)) return "modal";
  if (it.kind === "clip" && clipSampling(det).overLong) return "modal";
  return "open";
}

/** The modal's top-left inside the picker (`host` rect), at the tapped tile, kept on screen. */
export function anchorPosition(tile, host, box = { w: 340, h: 280 }) {
  const m = 8;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const left = clamp(tile.left - host.left, m, Math.max(m, host.width - box.w - m));
  const below = tile.bottom - host.top + 4;
  const top = below + box.h <= host.height - m ? below : Math.max(m, tile.top - host.top - box.h - 4);
  return { left: Math.round(left), top: Math.round(top) };
}

/**
 * Show `html` in the picker's anchored modal at the tapped tile. Only the modal moves: the tile
 * list keeps its scroll position (nothing scrolls into view, focus never scrolls).
 */
export function placeAnchor({ modal, tile, html, doc = globalThis.document }) {
  let el = modal.querySelector("#op-anchor");
  if (!el) {
    el = doc.createElement("div");
    el.id = "op-anchor";
    el.className = "op-anchor";
    el.setAttribute("role", "dialog");
    modal.appendChild(el);
  }
  el.innerHTML = html;
  const at = anchorPosition(tile.getBoundingClientRect(), modal.getBoundingClientRect());
  el.style.left = `${at.left}px`;
  el.style.top = `${at.top}px`;
  el.querySelector?.("input")?.focus?.({ preventScroll: true });
  return el;
}

// The form's values; when the owner left the detected grid as it was, the grid fields are dropped
// so the server uses the detected source itself (its exact rects), not an even split.
const GRID = ["columns", "rows", "frames"];
export function changedValues(values, det = {}) {
  const out = { ...values };
  if (!det.manual && GRID.every((k) => out[k] === (det[k] ?? undefined))) for (const k of GRID) delete out[k];
  return out;
}

export function renderPicker({ accept = "motion", title = "Open from gallery" } = {}) {
  const shows = showsFor(accept).map((k) => `<option value="${k}">${esc(SHOW[k].label)}</option>`).join("");
  const wheres = Object.entries(WHERE).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("");
  return `<div class="gen-scrim" id="op-scrim"><div class="gen-modal op-modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
<div class="gen-head"><h2>${esc(title)}</h2><button class="gen-x" id="op-close" type="button" data-local="close" aria-label="close">&times;</button></div>
<div class="g-filters op-controls"><div class="g-row"><label class="g-pill g-grow">Search<input id="op-q" type="search" data-local="picker-filter" placeholder="name or path"></label><label class="g-pill">Show<select data-local="picker-filter" id="op-show">${shows}</select></label><label class="g-pill">Where<select data-local="picker-filter" id="op-where">${wheres}</select></label><button class="btn" type="button" id="op-rescan" data-action="gallery_rescan">Rescan</button><span class="readout" id="op-count"></span></div></div>
<div class="op-list" id="op-list"><p class="screen-sub">Loading the gallery ...</p></div></div></div>`;
}

/** The form's numbers as a body fragment: blanks dropped. */
export function loadValues(form) {
  const out = {};
  for (const k of ["columns", "rows", "frames", "fps", "inSec", "outSec", "sampledFps"]) {
    const v = form.get?.(k);
    if (v !== null && v !== undefined && String(v).trim() !== "") out[k] = Number(v);
  }
  return out;
}

/** Open the picker. `onPick(item, values)` runs on the load form's submit; return false to keep it open. */
export function openGalleryPicker({ accept = "motion", title, onPick }) {
  const host = document.createElement("div");
  host.innerHTML = renderPicker({ accept, title });
  const scrim = host.firstElementChild;
  document.body.appendChild(scrim);
  const $ = (id) => scrim.querySelector(`#${id}`);
  const close = () => scrim.remove();
  const byId = new Map();
  let items = [];
  const render = () => {
    const kinds = SHOW[$("op-show").value].kinds;
    const q = $("op-q").value.trim().toLowerCase();
    const hits = items.filter((it) => kinds.includes(it.kind) && (!q || `${it.name}\n${it.path ?? ""}`.toLowerCase().includes(q)));
    $("op-count").textContent = `${hits.length} of ${items.length}`;
    $("op-list").innerHTML = renderTiles(hits);
    hydrateImages($("op-list"));
  };
  const detected = new Map();
  const load = async (rescan = false) => {
    try {
      const where = encodeURIComponent($("op-where").value);
      const out = await apiFetch(`open/catalog?accept=${accept === "image" ? "image" : "motion"}&where=${where}${rescan ? "&rescan=1" : ""}`);
      detected.clear();
      items = out.items;
      byId.clear();
      for (const it of items) byId.set(`${it.kind}:${it.id}`, it);
      render();
    } catch (e) {
      $("op-list").innerHTML = `<div class="callout-bad"><b>${esc(e.code ?? "ERROR")}</b> ${esc(e.message)}</div>`;
    }
  };
  $("op-close").addEventListener("click", close);
  scrim.addEventListener("click", async (e) => {
    if (e.target === scrim) return close();
    if (e.target.id === "op-rescan") {
      $("op-count").textContent = "rescanning ...";
      await apiFetch("gallery/rescan", { method: "POST", body: {} }).catch(() => null);
      return load(true);
    }
    if (e.target.id === "op-back") return scrim.querySelector("#op-anchor")?.remove();
    const t = e.target.closest?.("[data-op-id].op-tile");
    if (!t) return;
    e.preventDefault();
    const key = `${t.dataset.opKind}:${t.dataset.opId}`;
    const it = byId.get(key);
    if (!it) return;
    // A tap opens the item at once; only a guessed or missing grid, or an over-long clip, asks first
    // — in a small modal at the tapped tile, pre-filled from the detection (rule 11).
    const det = it.kind === "clip" || it.kind === "sheet" ? await apiFetch(`open/detect?id=${encodeURIComponent(it.id)}`).catch(() => ({ manual: it.kind === "sheet" })) : {};
    detected.set(key, det);
    if (tapPlan(it, det) === "open") {
      if ((await onPick(it, {})) !== false) close();
      return;
    }
    const sampling = it.kind === "clip" ? clipSampling(det) : null;
    placeAnchor({ modal: scrim.querySelector(".op-modal"), tile: t, html: renderLoadForm(it, { ...det, sampling }) });
  });
  scrim.addEventListener("input", (e) => e.target.id === "op-q" && render());
  scrim.addEventListener("change", (e) => {
    if (e.target.id === "op-show") render();
    if (e.target.id === "op-where") load();
  });
  scrim.addEventListener("submit", async (e) => {
    if (e.target.id !== "op-load") return;
    e.preventDefault();
    const key = `${e.target.dataset.opKind}:${e.target.dataset.opId}`;
    const it = byId.get(key);
    const values = changedValues(loadValues(new FormData(e.target)), detected.get(key));
    if (it && (await onPick(it, values)) !== false) close();
  });
  load();
  return scrim;
}
