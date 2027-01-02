// The Settings page's video section: which host serves Wan 2.2 (the Sprites default) when both
// provider keys are present. GET needs the link token, Save the page key — the same bar as the spend
// limits. Not a spend limit: the budget guard does not apply. Every server string goes through esc();
// every failure is settings-view.js's readable panel with Retry.
import { describeFailure, failurePanel, READ_ONLY_NOTE } from "./settings-view.js";
import { esc } from "./ss-common.js";

export const VIDEO_ROUTE = "/api/settings/video";
const SOURCE = {
  "only-key": "the only provider with a key",
  config: "chosen here",
  default: "default (both keys present, none chosen)",
  "no-key": "no key yet",
};

/** Pure: the section's markup from the GET body. `canEdit` = this tab holds the page key. */
export function renderVideoSection(v, canEdit) {
  const used = v.providers.find((p) => p.id === v.resolved.providerId);
  const opts = v.providers
    .map((p) => {
      const label = `${p.label}${p.keyPresent ? "" : " (no token)"}`;
      const title = p.keyPresent ? "" : ` title="Set ${esc(p.keyEnv)} in .env to use this provider"`;
      const sel = v.setting === p.id ? " selected" : "";
      return `<option value="${esc(p.id)}"${sel}${title}${p.keyPresent ? "" : ' class="st-nokey"'}>${esc(label)}</option>`;
    })
    .join("");
  const choose =
    canEdit
      ? `<label class="st-msg">Provider when both keys are set <select id="st-wan" data-action="studio_settings_set" aria-label="Wan 2.2 provider"><option value=""${v.setting ? "" : " selected"}>default (RunComfy)</option>${opts}</select></label> <button class="btn" type="button" id="st-wan-save" data-action="studio_settings_set">Save</button>`
      : `<span class="st-msg">${esc(READ_ONLY_NOTE)}</span>`;
  const noKey = v.providers.every((p) => !p.keyPresent)
    ? `<p class="st-msg">No video provider key is set yet. Add ${v.providers.map((p) => esc(p.keyEnv)).join(" or ")} to the project .env.</p>`
    : "";
  return `<h2>Video</h2><p class="st-msg">Sprites generate with ${esc(v.model)}, here on <b>${esc(used?.label ?? v.resolved.providerId)}</b> (${esc(SOURCE[v.resolved.source] ?? v.resolved.source)}). Stored as <code>video.wanProvider</code> in .playdreams/config.json.</p>${noKey}<div class="st-actions">${choose}<span class="st-msg" id="st-wan-msg" role="status"></span></div>`;
}

/** Load and wire the section into `host`; `call` is settings.js's authenticated fetch. */
export async function mountVideoSection(host, call, canEdit) {
  if (!host) return;
  let editable = canEdit;
  const show = (v) => {
    host.innerHTML = renderVideoSection(v, editable);
  };
  let shown = null;
  const load = async () => {
    try {
      shown = await call(VIDEO_ROUTE);
      show(shown);
    } catch (e) {
      host.innerHTML = `<h2>Video</h2>${failurePanel(e, "video")}`;
    }
  };
  const save = async () => {
    const value = host.querySelector("#st-wan")?.value || null;
    try {
      shown = await call(VIDEO_ROUTE, { body: { wanProvider: value }, keyed: true });
      show(shown);
      host.querySelector("#st-wan-msg").textContent = "Saved.";
    } catch (err) {
      const f = describeFailure(err);
      if (f.readOnly && shown) {
        editable = false;
        show(shown);
      }
      const m = host.querySelector("#st-wan-msg");
      if (!m) return;
      if (f.readOnly) m.textContent = `${f.what} ${f.todo}`;
      else m.innerHTML = failurePanel(err, "video-save");
    }
  };
  await load();
  host.addEventListener("click", (e) => {
    const retry = e.target.dataset?.retry;
    if (retry === "video") return load();
    if (retry === "video-save" || e.target.id === "st-wan-save") return save();
  });
}
