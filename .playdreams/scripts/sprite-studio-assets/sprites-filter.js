// The Sprites clip list's filters, sort and toolbar markup. PURE: node:test imports it directly.
// The takes list is small and already on the page, so filtering runs here, in the browser, with no
// host round trip (and never waits on a scan). The facets are SPRITE_FILTER_FACETS, the same names
// studio_filter validates; sort is the Gallery's (newest, oldest, path = character/action/take).
import { countText, dateControls, facetSelect, searchBox, sortOf, sortSelect } from "./list-toolbar.js";
import { SPRITE_FILTER_FACETS } from "./studio-reducer.js";

/** Each select facet → the take field it reads. */
const FIELD = Object.freeze({ character: "characterId", action: "actionId", origin: "origin", actor: "actor", model: "model" });
const LABELS = Object.freeze({ character: "Character", action: "Action", origin: "Origin", actor: "Actor", model: "Model" });

/** { character: { id: n }, action, origin, actor, model } over every take that has the field. */
export function takeFacets(takes) {
  const out = Object.fromEntries(Object.keys(FIELD).map((k) => [k, {}]));
  for (const t of takes ?? [])
    for (const [k, field] of Object.entries(FIELD)) {
      const v = t?.[field];
      if (typeof v === "string" && v) out[k][v] = (out[k][v] ?? 0) + 1;
    }
  return out;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A local day's first ms (`end`: the next day's), or null for "" / a malformed day. */
export function dayEdge(day, end = false) {
  const m = DAY.exec(String(day ?? ""));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (end ? 1 : 0)).getTime() : null;
}

const timeOf = (t) => {
  const ms = Date.parse(t?.createdAt ?? "");
  return Number.isNaN(ms) ? null : ms;
};
const keyOf = (t) => `${t.characterId ?? ""}/${t.actionId ?? ""}/${t.takeId ?? ""}`;
const byKey = (a, b) => keyOf(a).localeCompare(keyOf(b));
const tOf = (t) => timeOf(t) ?? Number.NEGATIVE_INFINITY;
const ORDER = {
  newest: (a, b) => tOf(b) - tOf(a) || byKey(a, b),
  oldest: (a, b) => tOf(a) - tOf(b) || byKey(a, b),
  path: byKey,
};

// Search covers what the Gallery's does (label, path, prompt) in clip terms.
const haystack = (t) =>
  [t.displayName, t.characterId, t.actionId, t.takeId, t.model, t.origin, t.prompt]
    .filter((s) => typeof s === "string")
    .join("\n")
    .toLowerCase();

/** The takes `f` (SPRITE_FILTER_FACETS) keeps, in `sort` order. A new array; `takes` is untouched. */
export function filterTakes(takes, f = {}, sort = "newest") {
  const from = dayEdge(f.from);
  const to = dayEdge(f.to, true);
  const text = typeof f.text === "string" ? f.text.trim().toLowerCase() : "";
  const keep = (t) => {
    for (const [k, field] of Object.entries(FIELD)) if (f[k] && t?.[field] !== f[k]) return false;
    if (from !== null || to !== null) {
      const ms = timeOf(t);
      if (ms === null || (from !== null && ms < from) || (to !== null && ms >= to)) return false;
    }
    return !text || haystack(t).includes(text);
  };
  return (takes ?? []).filter(keep).sort(ORDER[sortOf(sort)]);
}

/** True when any facet is set (the empty state says "no clip matches" rather than "no clips"). */
export const isFiltered = (f) => SPRITE_FILTER_FACETS.some((k) => f?.[k]);

/** The toolbar: Search; then Character / Action / Origin / Actor / Model, dates, Sort. */
export function renderSpriteFilters(takes, f = {}, sort = "newest") {
  const counts = takeFacets(takes);
  const names = {};
  for (const t of takes ?? []) if (t?.characterId && t.displayName) names[t.characterId] = t.displayName;
  const selects = Object.keys(FIELD)
    .map((k) => facetSelect(k, LABELS[k], counts[k], f[k] ?? "", k === "character" ? names : {}))
    .join("");
  return `<form class="g-filters sp-filters" id="sp-filters" data-action="studio_filter" autocomplete="off">
<div class="g-row">${searchBox("character, action, model or prompt", f.text)}</div>
<div class="g-row">${selects}
${dateControls(f.from, f.to)}
${sortSelect(sort)}</div>
</form>`;
}

/** The count line, as the Gallery's: the clips shown, "N clips". */
export const clipCount = (shown) => countText(shown, "clip");
