// The Gallery's delete and trash panels (plan 2026-11-20 §7, §11, task D3). Pure markup and the two
// flows, no DOM, so node:test imports it; gallery-delete.js docks the panels in the drawer (at the
// Delete button) and above the grid. In-page panels only, never the browser's confirm dialog.
// Every interpolated value is escaped: names, preset names and usage paths are project text.
//   deleteFlow({ item: { pathId, sha256, name }, meta, post }) → { html(), click("confirm"|"cancel") }
//     meta: the item route's { categories, inGameDetail, usages }. An in-game asset opens
//     "<name> is in the build" with its presets and file:line usages and "Delete anyway" (which
//     posts confirmInBuild); a server answer IN_BUILD_CONFIRM_REQUIRED turns a plain panel into it.
//   emptyFlow({ summary: { count, bytes, digest }, post }) → the same for Empty trash, which posts
//     { confirm: true, digest } so only the trash shown is emptied.
//   runDelete / runEmptyTrash: the posts (apiFetch: the tab's edit target rides every write, and a
//     write refused with EDIT_TARGET_REQUIRED opens the existing target picker and retries). Both
//     send the page key (keyed): a tab without it is refused BAD_PAGE_KEY, shown as PAGE_KEY_NOTE.
import { apiFetch, esc } from "./ss-common.js";

const SHA_RE = /^[0-9a-f]{64}$/;
export const PAGE_KEY_NOTE = "Open the Studio from Claude to delete.";
const noteOf = (code, message) => (code === "BAD_PAGE_KEY" ? PAGE_KEY_NOTE : message);
/** The note under the trash notice after a refused Empty trash. */
export const trashRefusal = (out) =>
  out?.code === "BAD_PAGE_KEY"
    ? `Nothing was removed. ${PAGE_KEY_NOTE}`
    : "Nothing was removed: the trash changed or could not be read. Try again.";

export function sizeText(n) {
  const b = Number(n) || 0;
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} MB`;
  if (b >= 1e3) return `${(b / 1e3).toFixed(1)} KB`;
  return `${b} B`;
}
const items = (n) => `${Number(n) || 0} item${Number(n) === 1 ? "" : "s"}`;
const useLine = (u) => `<li><code>${esc(u?.file)}:${Number(u?.line) || 0}</code></li>`;
const useList = (usages) =>
  Array.isArray(usages) && usages.length ? `<ul class="g-used">${usages.map(useLine).join("")}</ul>` : "";

/** The drawer's Delete for one registry item: its first file's version; none when gone or stale. */
export function deleteButton(rec, meta = {}) {
  const members = Array.isArray(rec?.file?.members) ? rec.file.members : [];
  const sha = (members[0] ?? rec?.file)?.sha256;
  if (!meta.pathId || !SHA_RE.test(String(sha ?? "")) || meta.missing || meta.changed || rec?.supersededBy)
    return "";
  return `<button class="btn ghost g-delete" type="button" data-action="art_delete" data-delete="${esc(meta.pathId)}" data-sha="${esc(sha)}">Delete</button>`;
}

/** The drawer's "Used in" list (file:line), or "" when the item route sent no usages. */
export function usedInBlock(usages) {
  if (!Array.isArray(usages)) return "";
  const body = usages.length ? useList(usages) : `<p class="dim g-sub">Not referenced by any scene, resource or script.</p>`;
  return `<h3 class="g-h">Used in</h3>${body}`;
}

const buttons = (ok, label, action) =>
  `<div class="g-dbtns"><button class="btn primary" type="button" data-${ok}confirm data-action="${action}">${label}</button><button class="btn ghost" type="button" data-${ok}cancel data-local="cancel">Cancel</button></div>`;

export function deletePanel({ name, inGame, inGameDetail, usages, note } = {}) {
  const msg = note ? `<p class="g-dnote" role="alert">${esc(note)}</p>` : "";
  if (!inGame)
    return `<div class="g-dpanel" role="group" aria-label="Delete"><p>Delete <b>${esc(name)}</b>? It moves to the trash.</p>${msg}${buttons("d", "Delete", "art_delete")}</div>`;
  const presets = Array.isArray(inGameDetail?.presets) ? inGameDetail.presets : [];
  const where = presets.length
    ? `<p class="g-sub">In game: ${presets.map(esc).join(", ")}</p>`
    : inGameDetail?.reason ? `<p class="g-sub">${esc(inGameDetail.reason)}</p>` : "";
  const used = useList(usages);
  return `<div class="g-dpanel g-dwarn" role="group" aria-label="Delete"><p><b>${esc(name)}</b> is in the build</p>${where}${used ? `<p class="g-sub">Used in</p>${used}` : ""}<p class="g-sub">It moves to the trash; files that use it are not changed.</p>${msg}${buttons("d", "Delete anyway", "art_delete")}</div>`;
}

/** The Gallery notice, only above the warn size: the trash size and Empty trash. */
export function trashNotice(t) {
  if (!t?.warn) return "";
  const n = Number(t.count ?? t.entries?.length) || 0;
  return `<div class="g-trash-note" role="status">The trash holds ${sizeText(t.totalBytes)} (${items(n)}); nothing leaves it on its own. <button class="btn ghost" type="button" data-trash-empty data-action="art_trash_empty">Empty trash</button></div>`;
}

export const emptyPanel = ({ count, bytes } = {}) =>
  `<div class="g-dpanel g-dwarn" role="group" aria-label="Empty trash"><p>Empty the trash: ${items(count)}, ${sizeText(bytes)}? This cannot be undone.</p>${buttons("t", "Empty trash", "art_trash_empty")}</div>`;

/** POST gallery/delete → { outcome: deleted | in-build | cancelled | refused, ... }. */
export async function runDelete(item, { confirmInBuild = false } = {}, deps = {}) {
  const post = deps.post ?? ((body) => apiFetch("gallery/delete", { method: "POST", body, keyed: true }, deps.api ?? {}));
  const body = { pathId: item.pathId, sha256: item.sha256, ...(confirmInBuild ? { confirmInBuild: true } : {}) };
  try {
    const r = await post(body);
    return { outcome: "deleted", trashId: r.trashId, files: r.files ?? [] };
  } catch (e) {
    const d = e?.details ?? {};
    if (e?.code === "IN_BUILD_CONFIRM_REQUIRED")
      return { outcome: "in-build", inGameDetail: d.inGameDetail ?? null, usages: d.usages ?? [] };
    if (e?.code === "EDIT_TARGET_CANCELLED") return { outcome: "cancelled" };
    return { outcome: "refused", code: e?.code ?? "ERROR", message: noteOf(e?.code, e?.message ?? String(e)) };
  }
}

/** POST gallery/trash/empty with the digest the panel showed. */
export function runEmptyTrash(summary, deps = {}) {
  const post = deps.post ?? ((body) => apiFetch("gallery/trash/empty", { method: "POST", body, keyed: true }, deps.api ?? {}));
  return post({ confirm: true, digest: summary.digest });
}

export function deleteFlow({ item, meta = {}, post, api } = {}) {
  let st = { inGame: meta.categories?.inGame === true, inGameDetail: meta.inGameDetail, usages: meta.usages, note: "" };
  return {
    html: () => deletePanel({ name: item.name, ...st }),
    async click(kind) {
      if (kind !== "confirm") return { outcome: "cancelled" };
      const out = await runDelete(item, { confirmInBuild: st.inGame }, { post, api });
      if (out.outcome === "in-build") st = { ...st, inGame: true, inGameDetail: out.inGameDetail ?? st.inGameDetail, usages: out.usages };
      if (out.outcome === "refused") st = { ...st, note: out.message };
      return out;
    },
  };
}

export function emptyFlow({ summary, post, api } = {}) {
  return {
    html: () => emptyPanel(summary),
    async click(kind) {
      if (kind !== "confirm") return { outcome: "cancelled" };
      try {
        const r = await runEmptyTrash(summary, { post, api });
        return { outcome: "emptied", removed: r.removed, bytes: r.bytes };
      } catch (e) {
        return { outcome: "refused", code: e?.code ?? "ERROR", message: e?.message ?? String(e) };
      }
    },
  };
}
