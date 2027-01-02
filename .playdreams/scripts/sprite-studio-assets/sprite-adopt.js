// The adopt form (?adopt=<art id>, plan 2026-11-20 §6.4): a sheet with a recorded grid and no sprite
// record. The form opens PRE-FILLED from the recorded source (GET open/mode → untrusted.hints) and
// names it; the owner may rename the sprite, set its kind and fps, and link a source clip with its
// in/out. Save posts sprite/adopt (into the tab's edit target) and opens the new sprite. The sheet
// itself is never written. Render functions are PURE; hint text comes from project files, so every
// value is escaped.
import { openGalleryPicker } from "./open-picker.js";
import { apiFetch, esc, pageHead } from "./ss-common.js";

const KINDS = ["character", "effect", "prop"];

/** Columns of a rect list: how many cells share the first row. */
export const columnsOf = (rects = []) => rects.filter((r) => r.y === rects[0]?.y).length;

/** A sprite id from the sheet's file name (the server checks it). */
export function spriteIdOf(path = "") {
  const stem = String(path).split("/").pop().replace(/\.[^.]+$/, "");
  const id = stem.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^[^a-z]+/, "").replace(/-?sheet$/, "").slice(0, 56).replace(/-+$/, "");
  return id || "sprite";
}

/** The pre-filled form for one adopt answer `{ id, path, untrusted: { hints } }`; `clip` once linked. */
export function renderAdoptForm(mode, clip = null) {
  const h = mode.untrusted?.hints ?? { rects: [], states: [] };
  const states = h.states.map((s) => `<li><b>${esc(s.name)}</b> &middot; ${s.frames.length} frames &middot; ${esc(s.fps)} fps &middot; ${s.loop ? "loops" : "once"}</li>`).join("");
  const kinds = KINDS.map((k) => `<option value="${k}">${k}</option>`).join("");
  const first = h.states[0] ?? {};
  const clipRow = clip
    ? `<p class="readout" id="ad-clip-name">Source clip: <b>${esc(clip.name)}</b> <span class="dim">${esc(clip.path ?? "")}</span></p><div class="gen-grid"><label class="gen-field">In (s)<input name="inSec" data-action="studio_sprite_adopt" type="number" min="0" step="0.001" value="${esc(clip.inSec ?? 0)}"></label><label class="gen-field">Out (s)<input name="outSec" data-action="studio_sprite_adopt" type="number" min="0" step="0.001" value="${esc(clip.outSec ?? "")}" placeholder="clip end"></label><label class="gen-field">Sampled fps<input name="sampledFps" data-action="studio_sprite_adopt" type="number" min="1" max="120" value="${esc(clip.sampledFps ?? "")}" placeholder="clip's own"></label></div>`
    : `<p class="hint-sm">No source clip linked.</p>`;
  return `<div class="sprite-adopt">${pageHead("Adopt sheet", esc(mode.path ?? ""))}
<form class="op-load" id="ad-form" data-id="${esc(mode.id)}">
<p class="op-found" id="ad-found">${mode.mode === "sprite" ? `Re-adopt into ${esc(mode.jsonRel)}: the grid is read again from its recorded source.` : ""}${h.rects.length} frames &middot; ${columnsOf(h.rects)} columns &middot; ${esc(first.fps ?? "?")} fps &middot; from <b>${esc(h.from ?? h.source)}</b> (${esc(h.source)})</p>
<ul class="ad-states">${states}</ul>
<div class="gen-grid"><label class="gen-field">Sprite id<input name="spriteId" data-action="studio_sprite_adopt" required pattern="[a-z][a-z0-9-]{0,62}" value="${esc(spriteIdOf(mode.path))}"></label><label class="gen-field">Name<input name="displayName" data-action="studio_sprite_adopt" value=""></label><label class="gen-field">Kind<select name="kind" data-action="studio_sprite_adopt">${kinds}</select></label><label class="gen-field">Playback fps<input name="fps" data-action="studio_sprite_adopt" type="number" min="1" max="120" value="${esc(first.fps ?? "")}"></label></div>
${clipRow}
<div class="gen-foot"><button class="btn" type="button" id="ad-link" data-action="studio_sprites_open">${clip ? "Change source clip" : "Link a source clip"}</button><span class="grow"></span><span id="ad-state"></span><button class="btn primary" type="submit" data-action="studio_sprite_adopt">Save sprite</button></div>
</form></div>`;
}

/** The adopt body from the form: hints with the owner's fps; the clip only when linked. */
export function adoptBody(mode, values, clip) {
  const body = { id: mode.id, spriteId: values.spriteId, kind: values.kind };
  if (mode.untrusted?.hints) {
    const hints = structuredClone(mode.untrusted.hints);
    const fps = Number(values.fps);
    if (fps > 0 && hints.states?.length) hints.states[0].fps = fps;
    body.hints = hints;
  }
  if (values.displayName) body.displayName = values.displayName;
  if (clip) {
    const num = (k) => (String(values[k] ?? "").trim() === "" ? undefined : Number(values[k]));
    body.sourceClip = { id: clip.id, inSec: num("inSec"), outSec: num("outSec"), sampledFps: num("sampledFps") };
  }
  return body;
}

/** Open the adopt form for art id `id` into `root`; `onSaved(path)` opens the new sprite. */
export async function openAdoptForm(root, id, { onSaved }) {
  const mode = { id, ...(await apiFetch(`open/mode?id=${encodeURIComponent(id)}`)) };
  // A sheet already adopted (mode sprite) re-adopts into its record: the server reads the grid again.
  if (mode.mode !== "adopt" && mode.mode !== "sprite") throw new Error(`this item opens as ${mode.mode}, not a sheet to adopt`);
  let clip = null;
  const paint = () => {
    root.innerHTML = renderAdoptForm(mode, clip);
  };
  paint();
  root.onclick = (e) => {
    if (e.target.id !== "ad-link") return;
    openGalleryPicker({
      accept: "clip",
      title: "Link a source clip",
      onPick: (it) => {
        clip = { id: it.id, name: it.name, path: it.path };
        paint();
        return true;
      },
    });
  };
  root.onsubmit = async (e) => {
    if (e.target.id !== "ad-form") return;
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.target).entries());
    const state = root.querySelector("#ad-state");
    try {
      const r = await apiFetch("sprite/adopt", { method: "POST", body: adoptBody(mode, values, clip) });
      onSaved(r.path);
    } catch (err) {
      if (state) state.textContent = err.message;
    }
  };
}
