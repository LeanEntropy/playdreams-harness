// The Generate modal's START and END frame slots. Each is filled from the gallery picker (Gallery
// PNGs and Images) or by an upload (a PNG reference of the take's character). The END slot is
// enabled only for a model whose catalogue conditioning includes "start+end" (window.SS_VIDEO_MODELS,
// server-injected from the provider info); otherwise it is disabled with the reason on hover. An
// empty start slot means the subject's primary reference, as before. Render functions are PURE.
import { openGalleryPicker } from "./open-picker.js";
import { apiFetch, esc, readJsonResponse, sessionToken, TOKEN_HEADER } from "./ss-common.js";

/** { ok, reason } for a model's end slot: the same rule the server enforces before reserving. */
export function endSlotFor(model) {
  if ((model?.conditioning ?? []).includes("start+end")) return { ok: true, reason: "" };
  return { ok: false, reason: `${model?.label ?? model?.id ?? "This model"} takes a start frame only (no end-frame conditioning)` };
}

export function renderSlot(role, { value = null, disabled = false, reason = "" } = {}) {
  const label = role === "start" ? "Start image" : "End image";
  const shown = value ? `<span class="gf-val" data-gf-val="${role}">${esc(value.name ?? value.id)} <code>${esc(value.id)}</code></span><button class="btn ghost" type="button" data-gf-clear="${role}" data-action="art_generate_take">Clear</button>` : `<span class="gf-val dim" data-gf-val="${role}">${role === "start" ? "the character's primary reference" : "none"}</span>`;
  const dis = disabled ? ` disabled title="${esc(reason)}"` : "";
  return `<div class="gf-slot${disabled ? " gf-off" : ""}" data-gf-slot="${role}"${disabled ? ` title="${esc(reason)}"` : ""}><span class="gf-label">${label}</span>${shown}<button class="btn" type="button" data-gf-pick="${role}" data-action="studio_sprites_open"${dis}>From gallery</button><label class="btn gf-up${disabled ? " gf-dis" : ""}"${disabled ? ` title="${esc(reason)}"` : ""}>Upload<input type="file" accept="image/png" data-gf-upload="${role}" data-action="studio_sprites_open" hidden${dis}></label></div>`;
}

export function renderFrameSlots(model, values = {}) {
  const end = endSlotFor(model);
  return `<div class="gf-slots" id="gf-slots">${renderSlot("start", { value: values.start })}${renderSlot("end", { value: end.ok ? values.end : null, disabled: !end.ok, reason: end.reason })}</div>`;
}

/** The body fields the slots add: { startImage?, endImage? } (ids only). */
export function frameFields(values, model) {
  const out = {};
  if (values.start) out.startImage = values.start.id;
  if (values.end && endSlotFor(model).ok) out.endImage = values.end.id;
  return out;
}

/**
 * Wire the slots inside `scrim`. `modelOf()` returns the selected model, `characterId()` the
 * subject an upload binds to. Returns { fields(), refresh() } — refresh re-renders after a model
 * change. `initial` = { start?, end? } as { id, name } (from "Open in Sprites").
 */
export function wireFrameSlots(scrim, { modelOf, characterId, initial = {} }) {
  const values = { ...initial };
  const host = () => scrim.querySelector("#gf-slots");
  const refresh = () => {
    host().outerHTML = renderFrameSlots(modelOf(), values);
  };
  scrim.addEventListener("click", (e) => {
    const clear = e.target.closest?.("[data-gf-clear]");
    if (clear) {
      delete values[clear.dataset.gfClear];
      return refresh();
    }
    const pick = e.target.closest?.("[data-gf-pick]");
    if (!pick || pick.disabled) return;
    const role = pick.dataset.gfPick;
    openGalleryPicker({
      accept: "image",
      title: role === "start" ? "Start image" : "End image",
      onPick: async (it) => {
        await apiFetch("open/image", { method: "POST", body: { id: it.id } });
        values[role] = { id: it.id, name: it.name };
        refresh();
      },
    });
  });
  scrim.addEventListener("change", async (e) => {
    const input = e.target.closest?.("[data-gf-upload]");
    if (!input?.files?.[0]) return;
    const role = input.dataset.gfUpload;
    const file = input.files[0];
    try {
      const res = await fetch(`/api/art-studio/character/${encodeURIComponent(characterId())}/reference?label=${encodeURIComponent(`${role}-frame`)}`, {
        method: "POST",
        headers: { [TOKEN_HEADER]: sessionToken(), "Content-Type": "image/png" },
        body: file,
      });
      const out = await readJsonResponse(res);
      values[role] = { id: out.imageId, name: file.name };
      refresh();
    } catch (err) {
      host().insertAdjacentText("beforeend", ` upload failed: ${err.message}`);
    }
  });
  return { fields: () => frameFields(values, modelOf()), refresh };
}
