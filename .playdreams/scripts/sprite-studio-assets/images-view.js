// Pure markup + request shaping for the Images page. No DOM, so node:test imports it directly.
// Every interpolated value is escaped (names, prompts, models and tags are untrusted). Images carry
// data-src — never src; the page fetches them with the session token and swaps in an object URL.
// The filter controls render from IMAGE_FILTER_FACETS, the same constant studio_filter validates,
// with the Gallery's shared toolbar pieces (list-toolbar.js): search, dates, quick ranges and sort.
import { dateControls, facetSelect, localZone, searchBox, sortOf, sortSelect } from "./list-toolbar.js";
import { esc } from "./ss-common.js";
import { APPROVED, IMAGE_FILTER_FACETS } from "./studio-reducer.js";

export const PAGE_SIZE = 60;
// A grid tile asks the media route for a server thumbnail (longest side, the Gallery's THUMB_PX);
// the full image is its data-fallback, and the detail panel and lightbox always use the full image.
export const TILE_THUMB_PX = 256;
export const SIZES = Object.freeze(["1024x1024", "1024x1536", "1536x1024"]);
export const BACKGROUNDS = Object.freeze(["transparent", "opaque"]);
export const MAX_COUNT = 8;
const LABELS = { subject: "Subject", tag: "Tag", op: "Made by", approved: "Approved", model: "Model" };
const APPROVED_LABEL = { "": "All", yes: "Approved", no: "Not approved" };
const usd = (n) => (Number.isFinite(n) ? `$${n.toFixed(n > 0 && n < 0.1 ? 3 : 2)}` : "$?");

/** The API list query for one page of the Images filters, in `sort` order (default newest). */
export function listQuery(filters, offset = 0, limit = PAGE_SIZE, sort = "newest") {
  const q = new URLSearchParams();
  for (const k of IMAGE_FILTER_FACETS) if (filters?.[k]) q.set(k, String(filters[k]));
  if ((filters?.from || filters?.to) && localZone()) q.set("tz", localZone());
  q.set("sort", sortOf(sort)); // always: the host's default is the collection's own order
  q.set("offset", String(Number(offset) || 0));
  q.set("limit", String(Number(limit) || PAGE_SIZE));
  return `images?${q.toString()}`;
}

function control(k, facets, value) {
  if (k === "approved")
    return `<label class="g-pill"><span>${LABELS[k]}</span><select name="approved" data-action="studio_filter">${APPROVED.map((v) => `<option value="${v}"${v === value ? " selected" : ""}>${APPROVED_LABEL[v]}</option>`).join("")}</select></label>`;
  return facetSelect(k, LABELS[k], facets?.[k], value);
}

/**
 * The filter bar, the Gallery's toolbar (list-toolbar.js): Search on top; then this page's own
 * dropdowns (subject, tag, made by, approved, model), From / To with the quick ranges, and Sort.
 */
export function renderFilters(facets, filters, sort = "newest") {
  const f = filters ?? {};
  const own = IMAGE_FILTER_FACETS.filter((k) => LABELS[k]).map((k) => control(k, facets, f[k] ?? "")).join("");
  return `<form class="g-filters im-filters" id="im-filters" data-action="studio_filter" autocomplete="off">
<div class="g-row">${searchBox("name, prompt, subject or tag", f.text)}</div>
<div class="g-row">${own}
${dateControls(f.from, f.to)}
${sortSelect(sort)}</div>
</form>`;
}

function tile(it, sel) {
  const badges = [
    it.op ? `<span class="badge info">${esc(it.op)}</span>` : "",
    it.approved ? `<span class="badge ok">approved</span>` : "",
    Number.isFinite(it.usd) && it.usd > 0 ? `<span class="badge">${usd(it.usd)}</span>` : "",
  ].join("");
  const on = sel.has(it.imageId) ? " sel" : "";
  return `<button type="button" class="g-tile im-tile${on}" data-action="studio_select" data-image="${esc(it.imageId)}" title="${esc(it.intent ? `${it.displayName}: ${it.intent}` : it.displayName)}"><div class="g-art checker"><img alt="" loading="lazy" data-src="${esc(`${it.url}?s=${TILE_THUMB_PX}`)}" data-fallback="${esc(it.url)}"></div><div class="g-cap"><div class="g-nm">${esc(it.displayName)}</div>${it.intent ? `<div class="g-sub im-intent">${esc(it.intent)}</div>` : ""}<div class="g-sub">${esc(it.subject ?? "no subject")} &middot; ${esc(it.imageId)}</div><div class="g-badges">${badges}</div></div></button>`;
}

/** The collection grid; `selection` marks the selected tiles. */
export function renderGrid(items, selection = []) {
  const sel = new Set(selection);
  return (items ?? []).map((it) => tile(it, sel)).join("");
}

export const renderEmpty = (filtered) =>
  `<p class="screen-sub g-empty">${filtered ? "No image matches these filters." : "No images yet. Create one from the panel on the right."}</p>`;

const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
const none = '<span class="dim">none</span>';
const imageLink = (p) =>
  `<a href="#" class="g-link" data-image="${esc(p.imageId)}">${esc(p.imageId)}</a>${p.role ? ` <span class="dim">${esc(p.role)}</span>` : ""}`;
// A parent with a role is a reference: its thumbnail is a button that opens it full size in the
// shared lightbox (data-full, plan 2026-11-20 §6.9).
const IMAGE_ID_RE = /^i-\d{3,6}$/;
const refThumb = (p) => {
  if (!p?.role || !IMAGE_ID_RE.test(String(p.imageId))) return "";
  const url = `/media/art-studio/image/${p.imageId}.png`;
  return ` <button type="button" class="g-ref-btn checker im-ref" data-full="${url}" data-local="viewer" aria-label="Open the ${esc(p.role)} reference ${p.imageId} full size"><img alt="" data-src="${url}"></button>`;
};
const parentLink = (p) => imageLink(p) + refThumb(p);
// `list` null = still loading, false = the lineage route failed, an array = the rows.
const lineageRow = (list, link = imageLink) =>
  list === null
    ? '<span class="dim">loading&hellip;</span>'
    : list === false
      ? '<span class="dim">unavailable</span>'
      : list.length
        ? list.map(link).join(" &middot; ")
        : none;

/**
 * The selected image in the docked detail panel: the Gallery's drawer pattern (head with Work on
 * this, the preview that opens full screen, the record and its lineage), plus the Create entry
 * points: Edit from this (a lineage child of this image) and New image. `lineage` is the lineage
 * route's { parents, children }, null while loading, or false when it failed.
 */
export function renderImageDetail(item, lineage = null) {
  const id = esc(item.imageId);
  const tags = (item.tags ?? []).map((t) => `<span class="badge">${esc(t)}</span>`).join(" ") || none;
  const prompt = item.generation?.prompt;
  const cost = Number.isFinite(item.usd) ? usd(item.usd) : '<span class="dim">unknown</span>';
  const pick = (k) => (lineage === null || lineage === false ? lineage : (lineage[k] ?? []));
  return `<div class="g-detail im-image">
<div class="g-dhead"><b class="g-nm">${esc(item.displayName)}</b><button class="btn g-work" type="button" data-action="studio_work_on" data-image="${id}">Work on this</button><button class="icon-btn" type="button" id="im-close" aria-label="close" data-local="close">&times;</button></div>
<div class="g-preview checker"><img alt="${esc(item.displayName)}" data-src="${esc(item.url)}" data-full="${esc(item.url)}" tabindex="0"></div>
<div class="im-actions"><button class="btn" type="button" data-action="art_generate_image" data-edit="${id}">Edit from this</button><a class="btn im-sprites" href="/art-studio?start=${encodeURIComponent(item.imageId)}" data-action="studio_sprites_open" title="Use as the start frame of a new take">Open in Sprites</a><button class="btn ghost" type="button" data-action="art_generate_image" data-create>New image</button></div>
<dl class="g-dl">
${item.intent ? row("Intent", esc(item.intent)) : ""}${row("Id", `<code>${id}</code>`)}${row("Subject", esc(item.subject ?? "none"))}${row("Made by", esc(item.op ?? "unknown"))}${row("Model", esc(item.model ?? "unknown"))}
${row("Size", `${Number(item.w) || "?"}&times;${Number(item.h) || "?"}`)}${row("Cost", cost)}${row("Approved", item.approved ? '<span class="badge ok">approved</span>' : '<span class="dim">not approved</span>')}
${row("Created", esc(item.createdAt ?? "unknown"))}${row("Tags", tags)}${row("Parents", lineageRow(pick("parents"), parentLink))}${row("Children", lineageRow(pick("children")))}
</dl>
${typeof prompt === "string" && prompt ? `<h3 class="g-h">Prompt</h3><pre class="g-prompt">${esc(prompt)}</pre>` : ""}
</div>`;
}

/** Models the free-prompt Create offers: keyed backends, never an edit model that needs a ref. */
export function createModels(backends) {
  return (backends ?? [])
    .filter((b) => b.keyPresent)
    .flatMap((b) => (b.models ?? []).filter((m) => !m.refsRequired));
}

const opt = (v, cur, label = v) =>
  `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(label)}</option>`;

/**
 * The Model dropdown: every Create-able model, keyed or not. A model whose provider key is missing
 * stays listed, disabled and greyed, with "(no token)"; its title names the env var to set. Only
 * presence is known here (the server sends keyPresent), never a value.
 */
export function modelOptions(backends, modelKey) {
  return (backends ?? [])
    .flatMap((b) => (b.models ?? []).filter((m) => !m.refsRequired).map((m) => ({ b, m })))
    .map(({ b, m }) => {
      const v = `${m.backend}|${m.id}`;
      if (b.keyPresent) return opt(v, modelKey, m.label);
      const tip = b.keyEnv ? `Set ${b.keyEnv} in .env to use this model` : "No key configured";
      return `<option value="${esc(v)}" class="im-nokey" disabled title="${esc(tip)}">${esc(m.label)} (no token)</option>`;
    })
    .join("");
}

/** True when no keyed provider is configured at all (a local backend needs no key). */
export const noProviderKey = (backends) =>
  !(backends ?? []).some((b) => b.keyEnv && b.keyPresent);

const noKeyHint = (backends) => {
  const envs = (backends ?? []).map((b) => b.keyEnv).filter(Boolean);
  return `<p class="dim im-hint">No image provider key is set yet. Add ${envs.map(esc).join(", ")} to the project .env and reopen the studio.</p>`;
};

/** The model's prompting do's and don'ts (its knowledge profile), folded by default. */
export function renderTips(tips) {
  const dos = tips?.dos ?? [];
  const donts = tips?.donts ?? [];
  if (!dos.length && !donts.length) return "";
  const li = (s, mark) => `<li>${mark} ${esc(s)}</li>`;
  return `<details class="im-tips dim"><summary>Prompting tips</summary><ul>${dos.map((s) => li(s, "[V]")).join("")}${donts.map((s) => li(s, "[X]")).join("")}</ul></details>`;
}

/** The stored image a Create edits (Edit from this), or null: only a canonical i-NNN id. */
const editSource = (form) =>
  typeof form?.fromImageId === "string" && /^i-\d{3,6}$/.test(form.fromImageId) ? form.fromImageId : null;

const ORIGINAL = "original";

/** What "Same as original" will do: generate a priced size, then fit it to the source locally. */
export function fitHint(fit) {
  if (!fit) return "";
  if (!fit.targetSize) return `<p class="dim im-note">Generates at ${esc(fit.sourceSize)}, the original's size.</p>`;
  return `<p class="dim im-note">The model has no ${esc(fit.sourceSize)} size: it generates ${esc(fit.generatedSize)} (the closest aspect ratio, priced at that size), then the studio scales and crops it to ${esc(fit.sourceSize)}.</p>`;
}

/** The detail panel's Create tab (free prompt, or an edit of `form.fromImageId`). */
export function renderCreate({ backends, form = {}, quote = null, status = "" }) {
  const models = createModels(backends);
  const model = models.find((m) => `${m.backend}|${m.id}` === form.model) ?? models.find((m) => m.isDefault) ?? models[0];
  const modelKey = model ? `${model.backend}|${model.id}` : "";
  const qualities = model?.qualities?.length ? model.qualities : ["auto"];
  const from = editSource(form);
  // An edit offers "Same as original" (the default): the source's exact dimensions.
  const sizes = [...(from ? [ORIGINAL] : []), ...(model?.sizes?.length ? model.sizes : SIZES)];
  const quality = qualities.includes(form.quality) ? form.quality : qualities.includes("high") ? "high" : qualities[0];
  const modelOpts = modelOptions(backends, modelKey);
  const priced = quote && Number.isFinite(quote.usd);
  const edits = from
    ? `<input type="hidden" name="fromImageId" value="${esc(from)}" data-action="art_generate_image"><p class="im-note">Edits <b>${esc(from)}</b>: the result is its lineage child. <button class="btn ghost" type="button" data-unedit data-action="art_generate_image">Start fresh</button></p>`
    : "";
  return `<form class="im-create" id="im-create" autocomplete="off">
${edits}<label class="g-field"><span>Subject</span><input name="subject" data-action="art_generate_image" required pattern="[a-z][a-z0-9-]{0,62}" placeholder="e.g. title-banner" value="${esc(form.subject ?? "")}"></label>
<label class="g-field"><span>Prompt</span><textarea name="prompt" data-action="art_generate_image" rows="5" maxlength="4000" required placeholder="what to draw">${esc(form.prompt ?? "")}</textarea></label>
<label class="g-field"><span>Model</span><select name="model" data-action="art_generate_image">${modelOpts}</select></label>
${model?.note ? `<p class="dim im-note">${esc(model.note)}</p>` : ""}
${renderTips(model?.tips)}
<div class="g-row">
<label class="g-field"><span>Size</span><select name="size" data-action="art_generate_image">${sizes.map((s) => opt(s, sizes.includes(form.size) ? form.size : sizes[0], s === ORIGINAL ? "Same as original" : s)).join("")}</select></label>
<label class="g-field"><span>Quality</span><select name="quality" data-action="art_generate_image">${qualities.map((q) => opt(q, quality)).join("")}</select></label>
<label class="g-field"><span>Background</span><select name="background" data-action="art_generate_image">${BACKGROUNDS.map((b) => opt(b, form.background ?? "transparent")).join("")}</select></label>
<label class="g-field"><span>Count</span><input type="number" name="count" data-action="art_generate_image" min="1" max="${MAX_COUNT}" value="${Number(form.count) || 1}"></label>
</div>
${priced ? fitHint(quote.fit) : ""}<div class="im-quote" id="im-quote">${priced ? `Quote: <b>${usd(quote.usd)}</b> for ${Number(quote.count) || 1} &times; ${esc(quote.model)}` : "Quote: &hellip;"}</div>
<button class="btn primary" type="submit" data-action="art_generate_image" id="im-generate"${models.length ? "" : " disabled"}>${priced && quote.usd > 0 ? `Generate &middot; ${usd(quote.usd)}` : "Generate"}</button>
<p class="readout" id="im-status" aria-live="polite">${esc(status)}</p>
${noProviderKey(backends) ? noKeyHint(backends) : ""}
</form>`;
}

/** The docked detail panel: its tab bar (Create in this release) and the tab's body. */
export function renderDetail(create) {
  return `<div class="g-dhead"><div class="g-nm">Create</div><button class="btn" type="button" id="im-close" aria-label="fold the panel" data-local="fold">&times;</button></div>
<div class="im-tabs" role="tablist"><button type="button" class="seg-btn on" data-local="tab" role="tab" aria-selected="true">Create</button></div>
${renderCreate(create)}`;
}

/** The estimate and generate bodies a Create form names (subject/prompt only on generate). */
export function createBodies(form, backends) {
  const models = createModels(backends);
  const m = models.find((x) => `${x.backend}|${x.id}` === form.model) ?? models.find((x) => x.isDefault) ?? models[0];
  const count = Math.min(MAX_COUNT, Math.max(1, Math.trunc(Number(form.count)) || 1));
  const shape = { backend: m?.backend, model: m?.id, size: form.size, quality: form.quality, count };
  const generate = {
    subject: String(form.subject ?? "").trim(),
    prompt: String(form.prompt ?? "").trim(),
    background: form.background,
    ...shape,
    ...(editSource(form) ? { fromImageId: editSource(form) } : {}),
  };
  // "Same as original" is priced against the source, so its estimate names the source too.
  const estimate = shape.size === ORIGINAL && generate.fromImageId ? { ...shape, fromImageId: generate.fromImageId } : shape;
  return { estimate, generate };
}
