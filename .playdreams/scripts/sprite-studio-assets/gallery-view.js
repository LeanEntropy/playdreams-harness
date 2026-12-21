// Pure markup + query-state for the Gallery tab. No DOM, so node:test imports it directly.
// Every interpolated value is escaped: paths, prompts, actors and models are untrusted.
// Images carry data-src (tiles) or data-preview (the drawer) — never src; the page fetches them
// with the session token and swaps in an object URL.
import { deleteButton, usedInBlock } from "./gallery-delete-view.js";
import { ignoreButton } from "./gallery-drawer-actions.js";
import { artLink, preview, spritesButton, workButton } from "./gallery-drawer-media.js";
import { modelFactsBlock, modelTileMedia } from "./gallery-model.js";
import { refsBlock } from "./gallery-refs.js";
import { noSourceBadge, sourceBlock } from "./gallery-source-view.js";
import { starButton, starMark } from "./gallery-star-view.js";
import { renderVideoBlock, videoTileMedia } from "./gallery-video.js";
import { esc } from "./ss-common.js";
export { wireRefInfo } from "./gallery-refs.js"; // the drawer's details strips (P2)
export { spritesButton };
import { CATEGORIES, withCategory } from "./studio-reducer.js";

const API = "/api/art-studio/gallery";
export const PAGE_SIZE = 60;
export const DEFAULTS = Object.freeze({
  category: "",
  kind: "",
  origin: "",
  actor: "",
  model: "",
  from: "",
  to: "",
  text: "",
  versions: "current",
  sort: "newest",
});
const KEYS = Object.keys(DEFAULTS);
/** The chips (plan 2026-11-20 §2): the key is the list's `category`, the facet's count key. */
export const CATEGORY_CHIPS = [
  ["", "All", "all"],
  ["game", "In Game", "game"],
  ["marketing", "Marketing", "marketing"],
  ["progress", "In Progress", "progress"],
  ["starred", "Starred", "starred"],
  ["nosource", "No source", "nosource"],
  ["agent", "Agent output", "agent"],
  ["screenshots", "Screenshots", "screenshots"],
];
const LOCATION_LABEL = {
  build: "In build",
  marketing: "Marketing",
  wip: "WIP",
  studio: "Studio",
  screenshot: "Screenshot",
};

/**
 * The filter state a query string names; unknown keys are ignored, absent ones default. Old links
 * (`location=build`, `inProgress=1`) open the matching category; `location=wip|studio` open All.
 */
export function stateFromQuery(search) {
  const sp = new URLSearchParams(String(search ?? "").replace(/^\?/, ""));
  const s = { ...DEFAULTS, category: withCategory(Object.fromEntries(sp)).category ?? "" };
  for (const k of KEYS) if (k !== "category" && sp.has(k)) s[k] = sp.get(k) ?? "";
  if (!CATEGORIES.includes(s.category)) s.category = "";
  if (s.versions !== "all") s.versions = "current";
  if (!["newest", "oldest", "path"].includes(s.sort)) s.sort = "newest";
  return s;
}

/** The query string (no leading "?") for a state; defaults are left out so a plain view is "". */
export function queryFromState(state) {
  const sp = new URLSearchParams();
  for (const k of KEYS) {
    const v = state?.[k];
    if (v != null && v !== "" && v !== DEFAULTS[k]) sp.set(k, String(v));
  }
  return sp.toString();
}

/**
 * The API list query for one page of a state: the unified gallery (`versions=1`, one item per
 * path, worktree-only items, In Progress) unless "older versions" asks for the plain one.
 */
export function listQuery(state, offset = 0, limit = PAGE_SIZE) {
  const q = apiFilters(state);
  return `gallery?${q ? `${q}&` : ""}offset=${Number(offset) || 0}&limit=${Number(limit) || PAGE_SIZE}`;
}

// The browser's zone: day bounds are local days (plan 2026-11-20 §6.8); the host uses it when valid.
const zone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
};
function apiFilters(state) {
  const sp = new URLSearchParams(queryFromState(state));
  if (sp.get("versions") !== "all") sp.set("versions", "1");
  else if (sp.get("category") === "progress") sp.delete("category"); // needs the versions view
  if ((sp.get("from") || sp.get("to")) && zone()) sp.set("tz", zone());
  return sp.toString();
}
/** The facets route for a state: every count follows the list's other filters. */
export const facetsQuery = (state) => `gallery/facets?${apiFilters(state)}`;

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** A quick range's From/To as local dates: today, yesterday, week (ISO: Monday to today), clear. */
export function quickRange(name, now = new Date()) {
  const day = (n) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
  if (name === "today") return { from: day(0), to: day(0) };
  if (name === "yesterday") return { from: day(-1), to: day(-1) };
  if (name === "week") return { from: day(-((now.getDay() + 6) % 7)), to: day(0) };
  return { from: "", to: "" };
}
const RANGES = [["today", "Today"], ["yesterday", "Yesterday"], ["week", "This week"], ["clear", "Clear"]];

// Option labels that say more than the raw value. "unknown" origin is art the scan found with no
// recorded provenance: the filter is where it is reviewed (never a chat line).
const OPTION_LABEL = { origin: { unknown: "unknown (observed)" } };

function select(name, label, counts, value) {
  const keys = Object.keys(counts ?? {}).sort();
  if (value && !keys.includes(value)) keys.unshift(value);
  const opts = keys
    .map((k) => {
      const n = counts?.[k];
      const sel = k === value ? " selected" : "";
      return `<option value="${esc(k)}"${sel}>${esc(OPTION_LABEL[name]?.[k] ?? k)}${n != null ? ` (${Number(n) || 0})` : ""}</option>`;
    })
    .join("");
  return `<label class="g-pill"><span>${label}</span><select name="${name}" data-action="studio_filter"><option value="">All</option>${opts}</select></label>`;
}

/** `index` is the facets route's project-index state; the In Progress chip needs it available. */
export function renderFilters(facets, state, index, { pinned = {} } = {}) {
  const f = facets ?? {};
  const s = { ...DEFAULTS, ...state };
  const counts = f.category ?? {};
  const chips = CATEGORY_CHIPS.filter(([k]) => k !== "progress" || index?.available).map(([k, label, n]) => {
    const on = s.category === k;
    return `<button type="button" class="g-chip${on ? " on" : ""}" data-category="${k}" data-action="studio_filter" aria-pressed="${on}">${label} <span class="n">${Number(counts[n]) || 0}</span></button>`;
  }).join("");
  const sort = ["newest", "oldest", "path"]
    .map((k) => `<option value="${k}"${s.sort === k ? " selected" : ""}>${k}</option>`)
    .join("");
  // Two compact rows: the category chips, search and Rescan; then the dropdowns (each label sits
  // inside its control) with the older-versions toggle at the end.
  return `<form class="g-filters" id="g-filters" data-action="studio_filter" autocomplete="off">
<div class="g-row">
<div class="g-chips" role="group" aria-label="category">${chips}</div>
<label class="g-pill g-grow"><span>Search</span><input type="search" name="text" placeholder="path, label or prompt" data-action="studio_filter" value="${esc(s.text)}"></label>
<span class="g-end"><span class="readout" id="g-status"></span><button class="btn ghost" type="button" id="g-scan-stop" data-action="art_scan_stop" hidden>Stop scanning</button><button class="btn" type="button" id="g-rescan" data-action="gallery_rescan">Rescan</button></span>
</div>
<div class="g-row">
${pinned.kind ? "" : select("kind", "Kind", f.kind, s.kind)}${select("origin", "Origin", f.origin, s.origin)}${select("actor", "Actor", f.actor, s.actor)}${select("model", "Model", f.model, s.model)}
<label class="g-pill"><span>From</span><input type="date" name="from" data-action="studio_filter" value="${esc(s.from)}"></label>
<label class="g-pill"><span>To</span><input type="date" name="to" data-action="studio_filter" value="${esc(s.to)}"></label>
<span class="g-ranges" role="group" aria-label="date range">${RANGES.map(([k, l]) => `<button type="button" class="btn ghost g-range" data-range="${k}" data-action="studio_filter">${l}</button>`).join("")}</span>
<label class="g-pill"><span>Sort</span><select name="sort" data-local="sort">${sort}</select></label>
<label class="g-toggle g-end"><input type="checkbox" name="versions" value="all" data-local="versions"${s.versions === "all" ? " checked" : ""}> older versions</label>
</div>
</form>`;
}

const tail = (p) => String(p ?? "").split("/").filter(Boolean).pop() ?? "";
const isChanged = (it) => Boolean(it?.changed || it?.supersededBy);

export const THUMB_PX = 256;
// A versioned item (versions=1) loads the default version's preview, cached by (sha256, rev); a
// branch-only item (no file on disk) previews its git object (G7).
const tileImg = (it) => {
  if (it.pathId && it.sha256 && it.rev)
    return `<img alt="" loading="lazy" data-src="${API}/preview/${esc(it.pathId)}/${esc(it.sha256)}?s=${THUMB_PX}&amp;r=${esc(it.rev)}" data-key="${esc(it.sha256)}:${esc(it.rev)}:${THUMB_PX}">`;
  if (it.pathId && it.gitId)
    return `<img alt="" loading="lazy" data-src="${API}/branch-preview/${esc(it.pathId)}/${esc(it.gitId)}?s=${THUMB_PX}" data-key="git-${esc(it.gitId)}:branch:${THUMB_PX}">`;
  return `<img alt="" loading="lazy" data-src="${API}/file/${esc(it.artId)}">`;
};
// Category badges (plan 2026-11-20 §8), one corner, never colour-only: a shape, a title and an
// aria-label each. In progress keeps the existing pill (with the pending count when above one).
const cbadge = (cls, label, inner) =>
  `<span title="${label}" aria-label="${label}" data-cbadge class="g-cbadge ${cls}">${inner}</span>`;
const DOT = `<svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="4"/></svg>`;
const SQUARE = `<svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><rect x="1.5" y="1.5" width="7" height="7"/></svg>`;
function badges(it) {
  const c = it.categories ?? {};
  const n = Number(it.pending?.versions) || 0;
  const out = [];
  if (c.inGame) out.push(cbadge("g-cb-game", "In game", DOT));
  if (c.marketing) out.push(cbadge("g-cb-mkt", "Marketing", SQUARE));
  if (it.noSource) out.push(noSourceBadge(it));
  if (it.pending || c.inProgress)
    out.push(`<span title="In progress" aria-label="In progress" data-cbadge class="badge run g-prog">In progress${n > 1 ? ` &middot; ${n}` : ""}</span>`);
  return out.length ? `<span class="g-cbadges">${out.join("")}</span>` : "";
}
// A quiet versions glyph when the asset has several versions and nothing pending.
function versionMark(it) {
  const c = Number(it.versionCount) || 0;
  if (it.pending || it.categories?.inProgress || c < 2) return "";
  return `<span class="g-stack" title="${c} versions" aria-label="${c} versions"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="2" y="5" width="9" height="9" rx="1.5"/><path d="M5 2.5h7.5a1.5 1.5 0 0 1 1.5 1.5V11.5"/></svg></span>`;
}

function tileArt(it) {
  if (isChanged(it)) return `<div class="g-art g-changed"><span>file changed &mdash; see newer version</span></div>`;
  const media =
    it.kind === "video" ? videoTileMedia(it) : it.kind === "model" ? modelTileMedia(it) : tileImg(it);
  const missing = it.missing ? `<span class="g-missing">missing</span>` : "";
  return `<div class="g-art checker">${media}${missing}${versionMark(it)}${badges(it)}${starMark(it)}</div>`;
}

// The card: file name, category badges and (video) duration only. Provenance, origin, model and
// actor live in the drawer (plan 2026-11-20 §11).
function tile(it) {
  return `<button type="button" class="g-tile${isChanged(it) ? " is-changed" : ""}" data-action="studio_select" data-art="${esc(it.artId ?? it.pathId)}" title="${esc(it.path)}">${tileArt(it)}<div class="g-cap"><div class="g-nm">${esc(tail(it.path))}</div></div></button>`;
}

export function renderGrid(items) {
  return (Array.isArray(items) ? items : []).map(tile).join("");
}

export function costText(cost) {
  const n = cost?.actualUsd ?? cost?.estUsd;
  if (!cost || cost.basis === "unknown" || typeof n !== "number" || !Number.isFinite(n))
    return "cost unknown";
  const which = cost.actualUsd != null ? "actual" : "est.";
  return `$${n >= 0.01 || n === 0 ? n.toFixed(2) : n.toFixed(4)} ${which} &middot; ${esc(cost.basis)}`;
}

const when = (iso) => {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(String(iso ?? ""));
  return m ? `${m[1]} ${m[2]} UTC` : (iso ?? "unknown");
};
const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** "18 Nov 2026, 14:02 · committed" in local time, from the item route's changedAt / dateBasis. */
export function changedText(meta) {
  const ms = Number(meta?.changedAt);
  if (!meta?.changedAt || !Number.isFinite(ms)) return `<span class="dim">unknown</span>`;
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const basis = meta.dateBasis ? ` &middot; ${esc(meta.dateBasis)}` : "";
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${hm}${basis}`;
}
const links = (ids) => {
  const list = (Array.isArray(ids) ? ids : ids ? [ids] : []).filter(Boolean);
  return list.length ? list.map(artLink).join(" ") : `<span class="dim">none</span>`;
};
const actorText = (a) => (a && typeof a === "object" ? (a.name ? `${a.type}:${a.name}` : a.type) : a);

function promptBlock(p) {
  if (!p || (p.sent == null && p.user == null)) return `<span class="dim">no prompt recorded</span>`;
  const sent = p.sent == null ? `<span class="dim">not recorded</span>` : `<pre class="g-prompt" id="g-sent">${esc(p.sent)}</pre><button class="btn ghost g-copy" type="button" data-copy="g-sent" data-local="copy">Copy</button>`;
  const user = p.user != null && p.user !== p.sent ? `<div class="g-sub">user prompt</div><pre class="g-prompt">${esc(p.user)}</pre>` : "";
  return `<div class="g-sub">sent prompt</div>${sent}${user}`;
}

/** The drawer. `meta` is the item route's { location, missing, changed } (+ optional children). */
export function renderDetail(record, meta = {}) {
  const rec = record ?? {};
  const g = rec.generator ?? {};
  const params = g.params && typeof g.params === "object"
    ? Object.entries(g.params).filter(([, v]) => v != null).map(([k, v]) => `${esc(k)}=${esc(v)}`).join(" &middot; ")
    : "";
  return `<div class="g-detail">
<div class="g-dhead">${starButton(rec, meta.starred)}<b class="g-nm">${esc(tail(rec.file?.path))}</b>${workButton(rec, meta)}${spritesButton(rec, meta)}${deleteButton(rec, meta)}${ignoreButton(rec)}<button class="icon-btn" type="button" id="g-close" aria-label="close" data-local="close">&times;</button></div>
${preview(rec, meta)}
<dl class="g-dl">
${row("Path", `<code>${esc(rec.file?.path)}</code>`)}${row("Location", esc(LOCATION_LABEL[meta.location] ?? meta.location ?? ""))}${row("Changed", changedText(meta))}${row("Created", esc(when(rec.createdAt)))}${row("Actor", esc(actorText(rec.actor)))}${row("Origin", esc(rec.origin ?? "unknown"))}${row("Source", sourceBlock(rec.artId, meta.source))}
${row("Provider", esc(g.provider ?? "—"))}${row("Model", esc(g.model ?? "—"))}${row("Op", esc(g.op ?? "—"))}${row("Params", params || `<span class="dim">none</span>`)}
${row("Cost", costText(rec.cost))}
${row("Parents", links(rec.parents))}${meta.children ? row("Children", links(meta.children)) : ""}${row("Supersedes", links(rec.supersedes))}${row("Superseded by", links(rec.supersededBy))}
</dl>
${usedInBlock(meta.usages)}${rec.file?.kind === "video" ? renderVideoBlock(meta) : ""}${rec.file?.kind === "model" ? modelFactsBlock(meta.model) : ""}
<h3 class="g-h">Prompt</h3>${promptBlock(rec.prompt)}
<h3 class="g-h">References</h3>${refsBlock(rec.refs)}
</div>`;
}

export function renderEmpty(state) {
  const filtered = queryFromState(state) !== "";
  return `<p class="screen-sub g-empty">${filtered ? "No art matches these filters." : "No registered art yet. Run Rescan to index the project's media."}</p>`;
}
