// The drawer's Set source flow (markup: gallery-source-view.js). Change / Set source opens the form
// in the Source row; "Pick in gallery" makes the next card click fill the parent instead of opening
// that card (a capture-phase handler, so gallery.js never sees it). Save is POST gallery/source,
// the same request the chat's art_set_source sends; the row repaints from the answer.
import { patchLineage, sourceBlock, sourceForm } from "./gallery-source-view.js";
import { apiFetch } from "./ss-common.js";

let picking = null; // the form waiting for a card click

const rowOf = (artId) => document.querySelector(`[data-source-of="${CSS.escape(artId)}"]`);
const msg = (form, text) => {
  const el = form.querySelector(".g-srcmsg");
  if (el) el.textContent = text;
};

function open(btn) {
  const row = btn.closest("[data-source-of]");
  if (!row) return;
  row.dataset.before = row.innerHTML;
  row.innerHTML = sourceForm(btn.dataset.sourceEdit, null);
}

async function save(form) {
  const artId = form.dataset.sourceForm;
  const body = { artId, kind: form.kind.value };
  if (body.kind === "derived") body.parent = form.parent.value.trim();
  if (form.note.value.trim()) body.note = form.note.value.trim();
  msg(form, "saving…");
  try {
    const r = await apiFetch("gallery/source", { method: "POST", body });
    const row = rowOf(artId);
    if (row) row.outerHTML = sourceBlock(artId, r.source);
    document.querySelector(`.g-tile[data-art="${CSS.escape(artId)}"] .g-cb-nosrc`)?.remove();
    refreshLineage();
  } catch (e) {
    msg(form, e.message || "could not save");
  }
}

/** Re-read the open drawer's item and repaint its Parents / Children (a derived source moves them). */
async function refreshLineage() {
  const detail = document.querySelector(".g-detail");
  const id = detail?.querySelector("[data-source-of]")?.dataset.sourceOf;
  if (!id) return;
  try {
    const { record, children } = await apiFetch(`gallery/item/${encodeURIComponent(id)}`);
    const kids = Array.isArray(children) ? children.map((c) => c.artId) : [];
    patchLineage(document.querySelector(".g-detail"), { parents: record?.parents, children: kids });
  } catch {}
}

/** A source set from chat (art_set_source, live "art" event): repaint the open row and the badge. */
export function applySource({ artId, source }) {
  const row = rowOf(artId);
  if (row && !row.querySelector("form")) row.outerHTML = sourceBlock(artId, source);
  if (source) document.querySelector(`.g-tile[data-art="${CSS.escape(artId)}"] .g-cb-nosrc`)?.remove();
  refreshLineage(); // the open drawer may be this image (Parents) or its parent (Children)
}

if (typeof window !== "undefined")
  window.addEventListener("ss:art", (e) => {
    if (e.detail?.kind === "source" && typeof e.detail.artId === "string") applySource(e.detail);
  });

if (typeof document !== "undefined") {
  document.addEventListener(
    "click",
    (e) => {
      if (picking) {
        const tile = e.target.closest?.(".g-tile[data-art]");
        if (tile) {
          e.preventDefault();
          e.stopPropagation();
          if (/^p-/.test(tile.dataset.art)) return msg(picking, "That image is not in the project yet: pick another");
          picking.parent.value = tile.dataset.art;
          msg(picking, "");
          picking = null;
          return;
        }
      }
      const edit = e.target.closest?.("[data-source-edit]");
      if (edit) return open(edit);
      const form = e.target.closest?.("[data-source-form]");
      if (!form) return;
      if (e.target.closest("[data-source-pick]")) {
        picking = form;
        return msg(form, "Click the image it was cut from");
      }
      if (e.target.closest("[data-source-cancel]")) {
        picking = null;
        const row = form.closest("[data-source-of]");
        if (row) row.innerHTML = row.dataset.before ?? "";
      }
    },
    true,
  );
  document.addEventListener("change", (e) => {
    const form = e.target.closest?.("[data-source-form]");
    if (form && e.target.name === "kind") form.querySelector(".g-srcparent").hidden = e.target.value !== "derived";
  });
  document.addEventListener("submit", (e) => {
    const form = e.target.closest?.("[data-source-form]");
    if (!form) return;
    e.preventDefault();
    save(form);
  });
}
