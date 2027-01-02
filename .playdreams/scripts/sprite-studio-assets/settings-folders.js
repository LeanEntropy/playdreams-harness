// The Settings page's Ignored folders section (spec 2026-11-21 §5): the folders the art scan skips
// and the Gallery hides. GET needs the link token, Add / Remove / Reset the page key, the same bar as
// the video host. A change applies on the next scan pass and Gallery read, with no restart. Every
// server string goes through esc(); a failure is settings-view.js's readable panel with Retry.
import { describeFailure, failurePanel, READ_ONLY_NOTE } from "./settings-view.js";
import { esc } from "./ss-common.js";

export const FOLDERS_ROUTE = "/api/settings/folders";

/** Pure: the section's markup from the GET body. `canEdit` = this tab holds the page key. */
export function renderFoldersSection(v, canEdit) {
  const rows = v.folders
    .map((d) => {
      const rm = canEdit
        ? ` <button class="btn ghost" type="button" data-action="studio_settings_set" data-unignore="${esc(d)}" aria-label="scan ${esc(d)} again">Remove</button>`
        : "";
      return `<li><code>${esc(d)}</code>${rm}</li>`;
    })
    .join("");
  const list = rows ? `<ul class="st-folders">${rows}</ul>` : `<p class="st-msg">No folder is ignored.</p>`;
  const edit = canEdit
    ? `<label class="st-msg">Folder <input id="st-folder" type="text" maxlength="240" data-action="studio_settings_set" placeholder="Game/exports" aria-label="folder to ignore"></label> <button class="btn" type="button" id="st-folder-add" data-action="studio_settings_set">Ignore</button> <button class="btn ghost" type="button" id="st-folder-reset" data-action="studio_settings_set">Reset to defaults</button>`
    : `<span class="st-msg">${esc(READ_ONLY_NOTE)}</span>`;
  const always = v.mandatory.map((d) => `<code>${esc(d)}</code>`).join(", ");
  return `<h2>Ignored folders</h2><p class="st-msg">The art scan skips these folders and the Gallery hides them. ${esc(v.hint)} Always skipped: ${always}. Stored as <code>artStudio.ignoredFolders</code> in .playdreams/config.json.</p>${list}<div class="st-actions">${edit}<span class="st-msg" id="st-folder-msg" role="status"></span></div>`;
}

/** Load and wire the section into `host`; `call` is settings.js's authenticated fetch. */
export async function mountFoldersSection(host, call, canEdit) {
  if (!host) return;
  let editable = canEdit;
  let shown = null;
  const show = (v) => {
    host.innerHTML = renderFoldersSection(v, editable);
  };
  const load = async () => {
    try {
      shown = await call(FOLDERS_ROUTE);
      show(shown);
    } catch (e) {
      host.innerHTML = `<h2>Ignored folders</h2>${failurePanel(e, "folders")}`;
    }
  };
  const save = async (body, done) => {
    try {
      shown = await call(FOLDERS_ROUTE, { body, keyed: true });
      show(shown);
      host.querySelector("#st-folder-msg").textContent = done;
    } catch (err) {
      const f = describeFailure(err);
      if (f.readOnly && shown) {
        editable = false;
        show(shown);
      }
      const m = host.querySelector("#st-folder-msg");
      if (m) m.textContent = f.readOnly ? `${f.what} ${f.todo}` : (err.message ?? "failed");
    }
  };
  await load();
  host.addEventListener("click", (e) => {
    if (e.target.dataset?.retry === "folders") return load();
    const un = e.target.closest("[data-unignore]")?.dataset.unignore;
    if (un) return save({ remove: [un] }, `Scanning ${un} again.`);
    if (e.target.id === "st-folder-reset") return save({ reset: true }, "Back to the defaults.");
    if (e.target.id !== "st-folder-add") return;
    const folder = host.querySelector("#st-folder")?.value.trim();
    if (folder) return save({ add: [folder] }, `Ignoring ${folder}.`);
  });
}
