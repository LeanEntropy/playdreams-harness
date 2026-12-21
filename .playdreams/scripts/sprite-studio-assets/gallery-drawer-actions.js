// The Gallery drawer's actions (plan 2026-11-20 §7, §11, task D3), split from gallery.js: Copy (the
// sent prompt) and Delete, plus the trash notice above the grid. Delete opens its in-page panel
// right under the drawer head, beside the button that was clicked (never a scroll jump, never the
// browser's confirm dialog); Empty trash opens its panel inside the notice. The markup and flows are
// gallery-delete-view.js; this module only docks them and reports back.
import { deleteFlow, emptyFlow, trashNotice, trashRefusal } from "./gallery-delete-view.js";
import { apiFetch, esc } from "./ss-common.js";

/** The folder an item lives in (a set: its first member's), or null at the project root / store. */
export function folderOf(rec) {
  const path = String(rec?.file?.members?.[0]?.path ?? rec?.file?.path ?? "");
  const i = path.lastIndexOf("/");
  return i > 0 && !path.startsWith(".playdreams/") ? path.slice(0, i) : null;
}

/** The drawer's "Ignore folder": adds the item's folder to Settings' Ignored folders. */
export function ignoreButton(rec) {
  const folder = folderOf(rec);
  if (!folder) return "";
  return `<button class="btn ghost g-ignore" type="button" data-action="studio_settings_set" data-ignore="${esc(folder)}" title="Ignore ${esc(folder)}: the scan skips it and the Gallery hides it (Settings, Ignored folders)">Ignore folder</button>`;
}

async function ignoreFolder(btn, onDone) {
  btn.disabled = true;
  try {
    await apiFetch("gallery/ignore-folder", { method: "POST", body: { folder: btn.dataset.ignore }, keyed: true });
    onDone?.({ outcome: "ignored" });
  } catch (e) {
    btn.disabled = false;
    btn.textContent = e.code === "BAD_PAGE_KEY" ? "Open the Studio from Claude" : "Could not ignore";
  }
}

function copyText(btn) {
  const text = document.getElementById(btn.dataset.copy)?.textContent ?? "";
  navigator.clipboard?.writeText(text).then(
    () => {
      btn.textContent = "Copied";
    },
    () => {
      btn.textContent = "Copy failed";
    },
  );
}

/**
 * wireDrawerActions(drawer, { current, onDeleted }). `current()` → { name, meta } of the open item
 * (meta: the item route's categories, inGameDetail, usages); `onDeleted(out)` after a delete.
 */
export function wireDrawerActions(drawer, { current, onDeleted }) {
  let flow = null;
  let host = null;
  const close = () => {
    host?.remove();
    host = null;
    flow = null;
  };
  const paint = () => {
    if (host && flow) host.innerHTML = flow.html();
  };
  drawer.addEventListener("click", async (e) => {
    const copy = e.target.closest("[data-copy]");
    if (copy) return copyText(copy);
    const ig = e.target.closest("[data-ignore]");
    if (ig) return ignoreFolder(ig, onDeleted); // the item leaves the Gallery, as on a delete
    const btn = e.target.closest("[data-delete]");
    if (btn) {
      const cur = current();
      if (!cur) return;
      close();
      const item = { pathId: btn.dataset.delete, sha256: btn.dataset.sha, name: cur.name };
      flow = deleteFlow({ item, meta: cur.meta });
      host = document.createElement("div");
      host.className = "g-dhost";
      (btn.closest(".g-dhead") ?? btn).after(host);
      paint();
      host.querySelector("[data-dconfirm]")?.focus();
      return;
    }
    if (!flow) return;
    if (e.target.closest("[data-dcancel]")) return close();
    const ok = e.target.closest("[data-dconfirm]");
    if (!ok) return;
    ok.disabled = true;
    const out = await flow.click("confirm");
    if (out.outcome === "deleted") {
      close();
      onDeleted?.(out);
    } else if (out.outcome === "cancelled") close();
    else paint(); // in the build (now with its usages) or a refusal note, in place
  });
  return { close };
}

/** The trash notice in `el` (only above the warn size) with its Empty trash panel. */
export function mountTrashNotice(el) {
  let summary = null;
  let flow = null;
  async function refresh() {
    try {
      summary = await apiFetch("gallery/trash");
      el.innerHTML = trashNotice(summary);
      el.hidden = !summary.warn;
    } catch {
      el.hidden = true;
    }
  }
  el.addEventListener("click", async (e) => {
    if (e.target.closest("[data-trash-empty]") && summary && !flow) {
      flow = emptyFlow({ summary });
      el.insertAdjacentHTML("beforeend", `<div class="g-dhost">${flow.html()}</div>`);
      return;
    }
    if (!flow) return;
    if (e.target.closest("[data-tcancel]")) {
      el.querySelector(".g-dhost")?.remove();
      flow = null;
      return;
    }
    if (!e.target.closest("[data-tconfirm]")) return;
    const out = await flow.click("confirm");
    flow = null;
    await refresh();
    if (out.outcome === "refused")
      el.insertAdjacentHTML("beforeend", `<p class="g-dnote" role="alert">${esc(trashRefusal(out))}</p>`);
  });
  refresh();
  return { refresh };
}
