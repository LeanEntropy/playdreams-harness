// "Import to <target>" in the version viewer (plan 2026-11-18 §9.4, §13). The destination is ONLY
// the tab's edit target (gallery-target.js), never the version on screen: a tab without one asks
// through the in-page picker first. The button is hidden on a version the target already holds
// (versions[].checkouts). A destination holding other content opens the in-page overwrite panel
// (never a native browser dialog); a version that changed since it was shown is reloaded, nothing copied.
import { CANCELLED, confirmOverwrite, ensureTarget, getTarget, onTargetChange } from "./gallery-target.js";
import { apiFetch, esc } from "./ss-common.js";

const notes = new Map(); // sha256 → the last import outcome shown on that row

/** The per-version action markup for createViewer's opts.versionAction. */
export function importAction(v, target = getTarget()) {
  const note = notes.get(v.sha256);
  const held = target && (v.checkouts ?? []).includes(target.checkoutId);
  const msg = note ? `<span class="g-vnote readout">${esc(note)}</span>` : "";
  if (held) return msg;
  const label = target?.label ? `Import to ${target.label}` : "Import…";
  return `<button type="button" class="btn g-import" data-import="${esc(v.sha256)}" data-action="art_import_version">${esc(label)}</button>${msg}`;
}

/**
 * Import one version of the open asset. `deps` (tests): { post, ensure, confirm } where confirm
 * takes (files, label) and resolves a boolean. →"imported" | "held" | "cancelled" | "changed" | "declined".
 */
export async function runImport(pathId, version, deps = {}) {
  const post = deps.post ?? ((body) => apiFetch("gallery/import", { method: "POST", body }));
  const ensure = deps.ensure ?? ensureTarget;
  const askOverwrite = deps.confirm ?? confirmOverwrite;
  let target;
  try {
    target = await ensure("import");
  } catch (e) {
    if (e?.code === CANCELLED) return "cancelled";
    throw e;
  }
  if ((version.checkouts ?? []).includes(target.checkoutId)) return "held";
  const body = { pathId, sha256: version.sha256, rev: version.rev };
  try {
    await post(body);
    return "imported";
  } catch (e) {
    if (e?.code === "CHANGED") return "changed";
    if (e?.code !== "OVERWRITE_NEEDS_CONFIRM") throw e;
    if (!(await askOverwrite(e.details?.files ?? [], target.label))) return "declined";
    await post({ ...body, confirmOverwrite: true });
    return "imported";
  }
}

const TEXT = {
  imported: (l) => `Imported to ${l}`,
  held: (l) => `Already in ${l}`,
  changed: () => "This version changed; showing the latest",
  declined: () => "Not imported",
};

/** Wires the Import buttons of `drawer` to `viewer` (gallery-versions createViewer). */
export function wireImport(drawer, viewer) {
  onTargetChange(() => viewer.refresh().catch(() => {}));
  drawer.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-import]");
    const st = viewer.state();
    if (!btn || !st) return;
    const version = st.asset.versions.find((v) => v.sha256 === btn.dataset.import);
    if (!version) return;
    btn.disabled = true;
    let note;
    try {
      const out = await runImport(st.pathId, version);
      note = out === "cancelled" ? null : TEXT[out](getTarget()?.label ?? "this working copy");
    } catch (x) {
      note = `Import failed: ${x?.message ?? x}`;
    }
    if (note) notes.set(version.sha256, note);
    else notes.delete(version.sha256);
    btn.disabled = false;
    await viewer.refresh().catch(() => {});
  });
}
