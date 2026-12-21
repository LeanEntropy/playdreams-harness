// The edit target's markup (plan 2026-11-18 §10, §13): the in-page picker, the quiet "Saves to"
// line and the in-page overwrite confirm, never a native browser dialog. The picker names each checkout
// by its label; branch, folder and commit appear only in its closed details line, and nothing is
// preselected (it takes no input about what is on screen). Render functions are pure strings;
// openPicker / openOverwrite dock a panel IN the page (never an overlay: the lightbox is the
// studio's one sanctioned overlay, studio-layout.test.mjs) and resolve with the choice.
import { esc } from "./ss-common.js";

function ago(ms) {
  const m = Math.floor(ms / 60e3);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

/** What a checkout is called in the page: never a branch or a folder. */
export function targetLabel(t) {
  if (t?.primary) return "Main project";
  if (t?.label && t.labelSource === "commit") return `Latest change: ${t.label}`;
  if (t?.label) return t.label;
  return Number.isFinite(t?.changedAgo) ? `Working copy · changed ${ago(t.changedAgo)}` : "Working copy";
}

const detailLine = (d) =>
  [d?.branch, d?.folder, d?.head ? String(d.head).slice(0, 7) : null].filter(Boolean).map(esc).join(" · ");

/** The picker body: one button per checkout, primary first; a details line per choice. */
export function renderPicker({ targets, reason }) {
  const list = [...(targets ?? [])].sort((a, b) => Number(b.primary === true) - Number(a.primary === true));
  const rows = list
    .map((t) => {
      const d = detailLine(t.detail);
      const more = d ? `<details class="et-detail"><summary>Details</summary><span>${d}</span></details>` : "";
      return `<li><button class="btn et-choice" type="button" data-target="${esc(t.checkoutId)}" data-local="edit-target">${esc(targetLabel(t))}</button>${more}</li>`;
    })
    .join("");
  const why = reason ? `<p class="screen-sub">Needed to ${esc(reason)}.</p>` : "";
  return `<div class="et-card" role="group" aria-labelledby="et-title">
<h2 class="et-title" id="et-title">Where should this tab save?</h2>${why}
<ul class="et-list">${rows || "<li>No working copy is available.</li>"}</ul>
<p class="et-note">Applies to this browser tab only.</p>
<div class="et-actions"><button class="btn" type="button" data-et-cancel data-local="cancel">Cancel</button></div></div>`;
}

/** "Saves to: <label>" with Change, once the tab has a target; nothing before. */
export function renderSavesTo(target) {
  if (!target) return "";
  const label = target.label ?? "this tab's working copy";
  return `<span class="et-saves readout">Saves to: <b>${esc(label)}</b> <button class="et-change" type="button" data-et-change data-local="edit-target">Change</button></span>`;
}

/** The overwrite confirm: every file whose content differs at the destination. */
export function renderOverwrite({ files, label }) {
  const rows = (files ?? []).map((f) => `<li><code>${esc(typeof f === "string" ? f : f?.rel)}</code></li>`).join("");
  return `<div class="et-card" role="group" aria-labelledby="et-ow-title">
<h2 class="et-title" id="et-ow-title">Replace files in ${esc(label ?? "this working copy")}?</h2>
<p class="screen-sub">These files already exist there with different content:</p>
<ul class="et-files">${rows}</ul>
<div class="et-actions"><button class="btn" type="button" data-overwrite="no" data-local="cancel">Cancel</button><button class="btn danger" type="button" data-overwrite="yes" data-action="art_import_version">Replace</button></div></div>`;
}

/**
 * Dock `html` in the page: before `anchor` when given, else at the top of the content column
 * (after the page header). `decide(event)` → undefined (keep open) | the answer; Escape cancels.
 */
function dock(html, decide, cancelValue, anchor) {
  return new Promise((resolve) => {
    const box = document.createElement("section");
    box.className = "et-panel";
    box.innerHTML = html;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      done(cancelValue);
    };
    const done = (v) => {
      box.removeEventListener("keydown", onKey);
      box.remove();
      resolve(v);
    };
    box.addEventListener("click", (e) => {
      const v = decide(e);
      if (v !== undefined) done(v);
    });
    box.addEventListener("keydown", onKey);
    const root = document.getElementById("ss-root") ?? document.body;
    const head = root.querySelector(":scope > .screen-head");
    if (anchor?.isConnected) anchor.before(box);
    else if (head) head.after(box);
    else root.prepend(box);
    const title = box.querySelector(".et-title");
    title?.setAttribute("tabindex", "-1");
    title?.focus();
    box.scrollIntoView?.({ block: "nearest" });
  });
}

/** The picker: resolves with the chosen checkoutId, or null on Cancel / Escape. */
export const openPicker = (targets, reason, anchor) =>
  dock(
    renderPicker({ targets, reason }),
    (e) => {
      if (e.target.closest("[data-et-cancel]")) return null;
      return e.target.closest("[data-target]")?.dataset.target;
    },
    null,
    anchor,
  );

/** The overwrite confirm: resolves true (Replace) or false. */
export const openOverwrite = (files, label, anchor) =>
  dock(
    renderOverwrite({ files, label }),
    (e) => {
      const b = e.target.closest("[data-overwrite]");
      return b ? b.dataset.overwrite === "yes" : undefined;
    },
    false,
    anchor,
  );
