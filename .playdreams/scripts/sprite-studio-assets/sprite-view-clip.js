// Clips in the sprite editor (plan 2026-11-20 §6.6, S7-S8). Picking a clip opens the editor at once:
// the current sprite (else a new one named after the clip) gains a state named after the clip, its
// frames extract at the clip's native rate in the import queue, and the progress shows in that
// state's panel — never on another page, never behind a confirm. When the frames land, the state is
// saved into the record (the tab's edit target) and the workspace repaints. Render functions are
// PURE; the extension wires "Add state from clip" into sprite-view.js (SPRITE_EXTENSIONS).
import { renderUploadState } from "./list-view.js";
import { openGalleryPicker } from "./open-picker.js";
import { openSpriteView, renderUnmapped, SPRITE_EXTENSIONS } from "./sprite-view.js";
import { apiFetch, esc, pageHead } from "./ss-common.js";

/** The state-from-clip body: the clip, the sprite (absent = a new one) and any in/out or rate. */
export function addStateBody(characterId, clipId, values = {}) {
  const body = { clipId };
  if (characterId) body.characterId = characterId;
  for (const k of ["inSec", "outSec", "sampledFps"]) if (Number.isFinite(values[k])) body[k] = values[k];
  return body;
}

/** A state being extracted: its name and the queue's progress, in the editor. */
export function renderPending({ state, status }) {
  return `<section class="sv-state sv-pending sel" data-state="${esc(state)}"><div class="sv-state-head"><h3>${esc(state)}</h3><span class="readout" id="sv-pending-state">${renderUploadState(status ?? { state: "queued" })}</span></div><p class="hint-sm">Extracting the clip's frames at its own rate; the state opens here when they land.</p></section>`;
}

/** Poll a state's extraction into `show(status)` until done or failed; → the last status. */
export async function followState(characterId, actionId, show, { wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (;;) {
    const s = await apiFetch(`sprite/state-status?characterId=${encodeURIComponent(characterId)}&actionId=${encodeURIComponent(actionId)}`);
    show(s);
    if (s.state === "done" || s.state === "failed" || s.state === "none") return s;
    await wait(800);
  }
}

/** Follow one pending state inside `panel`, then save it into the record. → the finish answer. */
export async function landState(panel, pending) {
  panel.innerHTML = renderPending({ state: pending.state });
  const show = (s) => {
    const el = panel.querySelector("#sv-pending-state");
    if (el) el.innerHTML = renderUploadState(s);
  };
  const last = await followState(pending.characterId, pending.actionId, show);
  if (last.state !== "done") throw new Error(last.error ?? `the clip's extraction ${last.state}`);
  return apiFetch("sprite/state/finish", { method: "POST", body: { characterId: pending.characterId, actionId: pending.actionId } });
}

/** POST sprite/state-from-clip: extraction starts now; → { characterId, actionId, state, jsonRel }. */
export const startClipState = (characterId, clipId, values) =>
  apiFetch("sprite/state-from-clip", { method: "POST", body: addStateBody(characterId, clipId, values) });

/**
 * ?sprite=<path>&pending=<actionId>&c=<characterId>&state=<name>: the editor opened on a new state.
 * A sprite that has no record yet shows its name and the pending state; one that has shows its
 * workspace with the pending state below. Either way the record then opens with the new state.
 */
export async function openPendingState(root, path, pending) {
  let shown = false;
  try {
    await openSpriteView(root, path);
    shown = true;
  } catch (e) {
    if (e.code !== "NOT_FOUND") throw e;
  }
  if (!shown) root.innerHTML = `<div class="sprite-view">${pageHead(pending.characterId, `new sprite &middot; ${esc(path)}`)}<div id="sv-states"></div><div id="sv-extra"></div></div>`;
  const panel = root.querySelector("#sv-extra");
  await landState(panel, pending);
  history.replaceState(null, "", `?sprite=${encodeURIComponent(path)}`);
  return openSpriteView(root, path);
}

// "Re-sample at N fps": the take re-extracts in place under the record's rev; its progress shows in
// that state's panel, then the frames that no longer map are listed there, never dropped silently.
SPRITE_EXTENSIONS.push((root, view, repaint, { reopen } = {}) => {
  for (const btn of root.querySelectorAll("[data-rs]"))
    btn.addEventListener("click", async () => {
      const i = Number(btn.dataset.rs);
      const st = view.media.states[i];
      const panel = root.querySelector(`#sv-state-x-${i}`);
      const fps = Number(root.querySelector(`#sv-rs-fps-${i}`)?.value);
      try {
        const body = { characterId: view.characterId, actionId: st.actionId, fps };
        await apiFetch("sprite/resample", { method: "POST", body, ifMatch: view.doc.rev });
        const done = await landState(panel, { characterId: view.characterId, actionId: st.actionId, state: st.name });
        repaint(await reopen());
        const after = root.querySelector(`#sv-state-x-${i}`);
        if (after) after.innerHTML = renderUnmapped(done.unmapped, done.lostEvents);
      } catch (err) {
        if (panel) panel.innerHTML = `<p class="amber">${esc(err.message)}</p>`;
      }
    });
});

SPRITE_EXTENSIONS.push((root, view, repaint, { reopen } = {}) => {
  const actions = root.querySelector(".sv-actions");
  if (!actions || actions.querySelector("#sv-add")) return;
  actions.insertAdjacentHTML("afterbegin", `<button class="btn" type="button" id="sv-add" data-action="studio_sprite_add_state">Add state from clip</button>`);
  actions.querySelector("#sv-add").addEventListener("click", () =>
    openGalleryPicker({
      accept: "clip",
      title: "Add a state from a clip",
      // The picker closes at once; the new state's progress shows in the editor.
      onPick: (it, values) => {
        if (it.kind !== "clip") return false;
        const panel = root.querySelector("#sv-extra");
        startClipState(view.characterId, it.id, values)
          .then((out) => landState(panel, out))
          .then(async () => repaint(await reopen()))
          .catch((err) => {
            panel.innerHTML = `<p class="amber">${esc(err.message)}</p>`;
          });
        return true;
      },
    }),
  );
});
