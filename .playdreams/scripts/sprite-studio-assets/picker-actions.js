// Everything the workspace writes: save here; approval, sheet build and export in later tasks. Every
// write carries If-Match: page.rev, keeps page.rev current, and turns a conflict into a notice —
// never a silent retry or a queued write (spec 5.12).
import { $, EXTENSIONS, showFocus, update } from "./picker-page.js";
import { isDirty, markSaved, MIN_FRAMES } from "./picker-state.js";
import { renderExportResult, renderExportSlot, renderMatteReport, renderMatteState, renderSaveState, renderSheetJson, renderSheetSummary, renderStageActions } from "./picker-view.js";
import { apiFetch, mediaBlobUrl } from "./ss-common.js";

export const CONFLICT = "This clip changed in another tab or from the terminal. Reload to see it; unsaved picks are not merged.";

export async function apiMutate(page, path, { method = "POST", body = {}, keyed = false } = {}) {
  try {
    const r = await apiFetch(path, { method, body, ifMatch: page.rev, keyed });
    if (Number.isInteger(r.rev)) page.rev = r.rev;
    page.notice = null;
    return r;
  } catch (e) {
    page.notice = e.code === "REVISION_CONFLICT" ? CONFLICT : e.message;
    return null;
  }
}

function showSaveState(page) {
  const dirty = isDirty(page.picker);
  const canSave = page.picker.order.length >= MIN_FRAMES;
  $(page, "#save").disabled = !(dirty && canSave);
  $(page, "#save-state").innerHTML = renderSaveState({ dirty, canSave, savedAt: page.picker.savedAt, notice: page.notice });
}

async function save(page) {
  const { characterId, actionId, takeId } = page.take;
  const { order, fps, pingpong, stride, events } = page.picker;
  const r = await apiMutate(page, `selection/${characterId}/${actionId}`, { method: "PUT", body: { takeId, frames: order, fps, pingpong, stride, events } });
  if (r) {
    const fresh = await apiFetch(`frames/${characterId}/${actionId}/${takeId}`);
    page.take = { ...page.take, ...fresh, frames: page.take.frames };
    update(page, markSaved(page.picker, r.selection.savedAt));
  } else update(page, page.picker);
}

EXTENSIONS.push((page) => {
  $(page, "#save").addEventListener("click", () => save(page));
  page.onUpdate.push(showSaveState);
});

function showSheet(page) {
  const { matte, sheet } = page.take;
  $(page, "#matte-state").innerHTML = renderMatteState(matte);
  $(page, "#matte-report").innerHTML = renderMatteReport(page.matteReport);
  const saved = !isDirty(page.picker) && page.picker.savedKey !== null;
  $(page, "#build-sheet").disabled = !(matte && saved);
  $(page, "#sheet-sum").textContent = sheet && !sheet.stale ? renderSheetSummary(sheet.meta) : sheet ? "out of date — rebuild" : "not built";
  if (!sheet || sheet.stale) return;
  $(page, "#sheet-json").innerHTML = renderSheetJson(sheet.meta);
  const img = $(page, "#sheet-img");
  mediaBlobUrl(sheet.imageUrl).then((u) => {
    img.src = u;
    img.hidden = false;
  });
}

async function refreshTake(page) {
  const { characterId, actionId, takeId } = page.take;
  const fresh = await apiFetch(`frames/${characterId}/${actionId}/${takeId}`);
  page.take = { ...page.take, ...fresh, frames: page.take.frames };
  page.rev = fresh.rev;
  // The §5.10 review report rides alongside the take view: worst frames first + component
  // disappearances. A report failure is not fatal to the picker — leave the last one and carry on.
  try {
    const r = await apiFetch(`frames/${characterId}/${actionId}/${takeId}/matte-report`);
    page.matteReport = r.report;
  } catch {
    /* the report is advisory; a fetch failure never blocks the picker */
  }
}

// Fetch the §5.10 review report and repaint just its panel. Fire-and-forget on open — the picker is
// usable while it loads, and a failure leaves the "loading" line rather than breaking the page.
async function loadMatteReport(page) {
  const { characterId, actionId, takeId } = page.take;
  try {
    const r = await apiFetch(`frames/${characterId}/${actionId}/${takeId}/matte-report`);
    page.matteReport = r.report;
    if (!page.closed) $(page, "#matte-report").innerHTML = renderMatteReport(page.matteReport);
  } catch {
    /* the report is advisory; a fetch failure never blocks the picker */
  }
}

EXTENSIONS.push((page) => {
  $(page, "#stage-actions").innerHTML = renderStageActions();
  loadMatteReport(page);
  // A worst-first chip JUMPS focus to that frame so the owner can inspect it and drop it from the play
  // order if the matte failed there — the picker's existing exclusion path. There is no re-include
  // control: the clean path does not re-materialise a dropped component, so the review guides toward
  // dropping bad frames, never toward a button that would claim to restore pixels it cannot.
  $(page, "#matte-report").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-review-frame]");
    if (!chip) return;
    page.focus = Number(chip.dataset.reviewFrame);
    update(page, page.picker);
    showFocus(page);
  });
  $(page, "#approve-clean").addEventListener("click", async () => {
    const { characterId, actionId, takeId } = page.take;
    const body = { verdict: $(page, "#matte-verdict").value };
    if (await apiMutate(page, `frames/${characterId}/${actionId}/${takeId}/approve`, { body }))
      await refreshTake(page);
    update(page, page.picker);
  });
  $(page, "#build-sheet").addEventListener("click", async () => {
    const { characterId, actionId } = page.take;
    if (await apiMutate(page, `sheet/${characterId}/${actionId}`)) {
      await refreshTake(page);
      $(page, "#sheet-fold").open = true;
    }
    update(page, page.picker);
  });
  page.onUpdate.push(showSheet);
});

// The take-approval chips: approving a DIFFERENT take reselects it and restales the selection, the
// matte verdict, the sheet and the exports (all by clean hash, server-side). On success we reopen the
// picker AT the newly selected take so the whole chain repaints against its own clean set; the selected
// chip is a no-op. A conflict/refusal becomes page.notice via apiMutate — never a silent reselection.
EXTENSIONS.push((page) => {
  const chips = $(page, "#take-chips");
  if (!chips) return;
  chips.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-approve-take]");
    if (!btn || btn.classList.contains("sel")) return;
    const { characterId, actionId } = page.take;
    const takeId = btn.dataset.approveTake;
    if (await apiMutate(page, `takes/${characterId}/${actionId}/${takeId}/approve`)) {
      history.pushState(null, "", `?take=${characterId}/${actionId}/${takeId}`);
      window.dispatchEvent(new PopStateEvent("popstate")); // studio.js re-routes to the approved take
      return;
    }
    update(page, page.picker); // a refusal only repaints the notice; the viewed take is unchanged
  });
});

EXTENSIONS.push((page) => {
  $(page, "#export-slot").innerHTML = renderExportSlot();
  $(page, "#export-godot").addEventListener("click", async () => {
    const { characterId, actionId } = page.take;
    // The chosen engine, plus a blank folder that keeps each engine's default; a subpath is
    // validated + contained server-side. Only a non-empty value is sent — never a filesystem/absolute path.
    const engine = $(page, "#export-engine").value;
    const dest = $(page, "#export-dest").value.trim();
    const body = dest ? { engine, dest } : { engine };
    const r = await apiMutate(page, `export/${characterId}/${actionId}`, { body, keyed: true });
    $(page, "#export-result").innerHTML = r ? renderExportResult({ ok: true, ...r }) : renderExportResult({ ok: false, error: page.notice });
    update(page, page.picker);
  });
  page.onUpdate.push((p) => {
    const sheet = p.take.sheet;
    $(p, "#export-godot").disabled = !sheet || sheet.stale || isDirty(p.picker);
  });
});
