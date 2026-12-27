// The list pages' shared toolbar (Gallery, 3D, Images, Sprites): the facet dropdowns with counts,
// Search, From / To with the Today / Yesterday / This week / Clear buttons, Sort and the item count.
// Markup and the quick ranges are PURE (node:test imports them); wireToolbar is the one DOM part,
// used by the pages whose controls all go straight to the studio store (Images, Sprites). Every
// interpolated value is escaped: facet values come from records and are untrusted.
import { esc } from "./ss-common.js";

export const SORTS = Object.freeze(["newest", "oldest", "path"]);
export const RANGES = Object.freeze([["today", "Today"], ["yesterday", "Yesterday"], ["week", "This week"], ["clear", "Clear"]]);

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** A quick range's From/To as local dates: today, yesterday, week (ISO: Monday to today), clear. */
export function quickRange(name, now = new Date()) {
  const day = (n) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
  if (name === "today") return { from: day(0), to: day(0) };
  if (name === "yesterday") return { from: day(-1), to: day(-1) };
  if (name === "week") return { from: day(-((now.getDay() + 6) % 7)), to: day(0) };
  return { from: "", to: "" };
}

// The browser's zone: day bounds are local days (plan 2026-11-20 §6.8); the host uses it when valid.
export const localZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
};

/** A sort value a page accepts; anything else is the default, newest. */
export const sortOf = (v) => (SORTS.includes(v) ? v : "newest");

/**
 * A facet dropdown: "All" then each counted value, sorted, with its count. A set value the counts
 * no longer hold stays listed (and selected). `labels` maps a raw value to a friendlier label.
 */
export function facetSelect(name, label, counts, value, labels = {}) {
  const keys = Object.keys(counts ?? {}).sort();
  if (value && !keys.includes(value)) keys.unshift(value);
  const opts = keys
    .map((k) => {
      const n = counts?.[k];
      const sel = k === value ? " selected" : "";
      return `<option value="${esc(k)}"${sel}>${esc(labels[k] ?? k)}${n != null ? ` (${Number(n) || 0})` : ""}</option>`;
    })
    .join("");
  return `<label class="g-pill"><span>${label}</span><select name="${name}" data-action="studio_filter"><option value="">All</option>${opts}</select></label>`;
}

/** The Search box (the `text` facet), growing to fill its row. */
export const searchBox = (placeholder, value) =>
  `<label class="g-pill g-grow"><span>Search</span><input type="search" name="text" placeholder="${esc(placeholder)}" data-action="studio_filter" value="${esc(value ?? "")}"></label>`;

/** From / To (local days) and the quick range buttons. */
export function dateControls(from, to) {
  const ranges = RANGES.map(([k, l]) => `<button type="button" class="btn ghost g-range" data-range="${k}" data-action="studio_filter">${l}</button>`).join("");
  return `<label class="g-pill"><span>From</span><input type="date" name="from" data-action="studio_filter" value="${esc(from ?? "")}"></label>
<label class="g-pill"><span>To</span><input type="date" name="to" data-action="studio_filter" value="${esc(to ?? "")}"></label>
<span class="g-ranges" role="group" aria-label="date range">${ranges}</span>`;
}

/** The Sort dropdown: a page-local choice (data-local), kept in the page's query string. */
export function sortSelect(value) {
  const s = sortOf(value);
  const opts = SORTS.map((k) => `<option value="${k}"${s === k ? " selected" : ""}>${k}</option>`).join("");
  return `<label class="g-pill"><span>Sort</span><select name="sort" data-local="sort">${opts}</select></label>`;
}

/** "1 item" / "N items" (or another noun). */
export const countText = (n, noun = "item") => `${Number(n) || 0} ${noun}${Number(n) === 1 ? "" : "s"}`;

/**
 * Wire a toolbar form inside `root`: a changed control is a studio_filter facet (`filter(patch)`)
 * unless it is page-local (`local(name, value)`, e.g. sort); Search is debounced; a quick range
 * button sets From and To together; the form never submits.
 */
export function wireToolbar(root, formId, { filter, local = () => {}, delay = 300 }) {
  const inForm = (el) => el?.closest?.(`#${formId}`);
  root.addEventListener("change", (e) => {
    const el = e.target;
    if (!inForm(el) || el.name === "text") return;
    if (el.dataset.local) return local(el.name, el.value);
    filter({ [el.name]: el.value });
  });
  let typing = null;
  root.addEventListener("input", (e) => {
    if (e.target.name !== "text" || !inForm(e.target)) return;
    clearTimeout(typing);
    typing = setTimeout(() => filter({ text: e.target.value }), delay);
  });
  root.addEventListener("click", (e) => {
    const range = e.target.closest?.("[data-range]");
    if (range && inForm(range)) filter(quickRange(range.dataset.range));
  });
  root.addEventListener("submit", (e) => {
    if (e.target.id === formId) e.preventDefault();
  });
}
