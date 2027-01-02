// The Gallery's source markup (pure, no DOM): the drawer's Source row, the Set source form and the
// card's "no source" badge. The kinds mirror art-source.mjs SOURCE_KINDS (a test pins the match).
// Derived links its parent image (data-art selects it, like the Parents row).
import { esc } from "./ss-common.js";

export const SOURCE_KIND_OPTIONS = [
  ["generated", "Generated"],
  ["screenshot", "Screenshot from a build"],
  ["derived", "Cut out or cropped from another image"],
  ["imported", "Imported file"],
  ["hand-authored", "Hand-made"],
  ["other", "Other (say where)"],
];
const Q = `<svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="4" stroke-dasharray="2 1.4"/></svg>`;

/** The card's badge when the image has no recorded source. */
export const noSourceBadge = (it) =>
  it?.noSource ? `<span title="No source recorded" aria-label="No source recorded" data-cbadge class="g-cbadge g-cb-nosrc">${Q}</span>` : "";

/** The Source row's content: the source (or "No source recorded") and the Set / Change button. */
export function sourceBlock(artId, source) {
  const s = source ?? null;
  let text = `<span class="g-nosrc">No source recorded</span>`;
  if (s) {
    const parent = s.artId ? ` <a href="#" class="g-link" data-art="${esc(s.artId)}">${esc(s.artId)}</a>` : "";
    const model = s.model ? ` &middot; ${esc(s.model)}` : "";
    const note = s.note ? `<div class="g-sub">${esc(s.note)}</div>` : "";
    const inh = s.inherited ? ` <span class="dim">(from the previous version)</span>` : "";
    const by = s.by ? ` <span class="dim">&middot; set by ${esc(s.by)}</span>` : "";
    text = `${esc(s.label ?? s.kind)}${parent}${model}${inh}${by}${note}`;
  }
  const btn = artId ? ` <button class="btn ghost g-srcedit" type="button" data-action="art_set_source" data-source-edit="${esc(artId)}">${s ? "Change" : "Set source"}</button>` : "";
  return `<span class="g-src" data-source-of="${esc(artId ?? "")}">${text}${btn}</span>`;
}

/** The inline form. `cur` is the current source (prefills the kind). */
export function sourceForm(artId, cur) {
  const kind = cur?.kind && SOURCE_KIND_OPTIONS.some(([k]) => k === cur.kind) ? cur.kind : "screenshot";
  const opts = SOURCE_KIND_OPTIONS.map(([k, l]) => `<option value="${k}"${k === kind ? " selected" : ""}>${l}</option>`).join("");
  return `<form class="g-srcform" data-source-form="${esc(artId)}" autocomplete="off">
<label class="g-pill"><span>Source</span><select name="kind" data-action="art_set_source">${opts}</select></label>
<span class="g-srcparent"${kind === "derived" ? "" : " hidden"}><label class="g-pill"><span>From</span><input name="parent" data-action="art_set_source" placeholder="art id, path or file name" value="${esc(cur?.kind === "derived" ? (cur.artId ?? "") : "")}"></label> <button class="btn ghost" type="button" data-local="pick" data-source-pick>Pick in gallery</button></span>
<label class="g-pill g-grow"><span>Note</span><input name="note" data-action="art_set_source" maxlength="300" value="${esc(cur?.note ?? "")}"></label>
<button class="btn" type="submit" data-action="art_set_source">Save</button> <button class="btn ghost" type="button" data-local="cancel" data-source-cancel>Cancel</button>
<div class="g-sub g-srcmsg" role="status"></div>
</form>`;
}

/** A lineage cell: the ids as selecting links (as the drawer's own rows render them), or none. */
export function lineageLinks(ids) {
  const list = (Array.isArray(ids) ? ids : ids ? [ids] : []).filter(Boolean);
  if (!list.length) return `<span class="dim">none</span>`;
  return list.map((id) => `<a href="#" class="g-link" data-art="${esc(id)}">${esc(id)}</a>`).join(" ");
}

/** Repaint the open drawer's Parents and Children cells (`detail`: the .g-detail element). */
export function patchLineage(detail, { parents, children }) {
  for (const dt of detail?.querySelectorAll?.("dt") ?? []) {
    const name = dt.textContent;
    if (name !== "Parents" && name !== "Children") continue;
    const dd = dt.nextElementSibling;
    if (dd) dd.innerHTML = lineageLinks(name === "Parents" ? parents : children);
  }
}
