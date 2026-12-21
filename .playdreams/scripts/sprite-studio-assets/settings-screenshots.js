// The Settings page's Screenshots section (owner request 2026-12-16): how many captures the runners
// keep (`screenshots.retention` in .playdreams/config.json, lib/screenshot-retention.mjs). GET needs
// the link token, Save the page key, the same bar as Ignored folders. A value in the env
// (PLAYDREAMS_SCREENSHOT_RETENTION) wins over this one; the section says so and names the key.
// Every server string goes through esc(); a failure is settings-view.js's readable panel with Retry.
import { describeFailure, failurePanel, READ_ONLY_NOTE } from "./settings-view.js";
import { esc } from "./ss-common.js";

export const SCREENSHOTS_ROUTE = "/api/settings/screenshots";

const kept = (n) => (n === 0 ? "every capture (no limit)" : `the newest ${n} captures`);

/** Pure: the section's markup from the GET body. `canEdit` = this tab holds the page key. */
export function renderScreenshotsSection(v, canEdit) {
  const min = Number(v.min) || 10;
  const now = `<p class="st-msg">Each capture runner keeps <strong>${esc(kept(v.effective))}</strong> in its own folder and deletes older ones. Captures are listed in the Gallery under the <strong>Screenshots</strong> chip, never under All or In Game.</p>`;
  const env = v.envOverride
    ? `<p class="st-msg">Set by <code>${esc(v.envVar)}</code> in the env (.env, the publisher file or the OS environment), which wins over this page. Change or remove it on the Keys page to use the value here${v.configured === null ? "" : ` (${esc(kept(v.configured))})`}.</p>`
    : "";
  const warn = v.warning ? `<p class="st-msg bad" role="alert">${esc(v.warning)}</p>` : "";
  const shown = v.configured ?? v.effective;
  const all = shown === 0;
  const edit = canEdit
    ? `<label class="st-msg">Keep the newest <input id="st-shots-keep" type="number" min="${min}" step="1" value="${all ? "" : esc(String(shown))}"${all ? " disabled" : ""} data-action="studio_settings_set" aria-label="captures to keep"></label> <label class="st-msg"><input id="st-shots-all" type="checkbox" data-action="studio_settings_set"${all ? " checked" : ""}> Keep everything</label> <button class="btn" type="button" id="st-shots-save" data-action="studio_settings_set">Save</button> <button class="btn ghost" type="button" id="st-shots-reset" data-action="studio_settings_set">Default (${esc(String(v.default))})</button>`
    : `<span class="st-msg">${esc(READ_ONLY_NOTE)}</span>`;
  return `<h2>Screenshots</h2>${now}${env}${warn}<div class="st-actions">${edit}<span class="st-msg" id="st-shots-msg" role="status"></span></div><p class="st-msg">A whole number from ${esc(String(min))} up, or Keep everything. Stored as <code>${esc(v.key)}</code> in .playdreams/config.json; <code>${esc(v.envVar)}</code> in .env overrides it.</p>`;
}

/** Load and wire the section into `host`; `call` is settings.js's authenticated fetch. */
export async function mountScreenshotsSection(host, call, canEdit) {
  if (!host) return;
  let editable = canEdit;
  let shown = null;
  const show = (v) => {
    host.innerHTML = renderScreenshotsSection(v, editable);
  };
  const load = async () => {
    try {
      shown = await call(SCREENSHOTS_ROUTE);
      show(shown);
    } catch (e) {
      host.innerHTML = `<h2>Screenshots</h2>${failurePanel(e, "screenshots")}`;
    }
  };
  const save = async (retention, done) => {
    try {
      shown = await call(SCREENSHOTS_ROUTE, { body: { retention }, keyed: true });
      show(shown);
      host.querySelector("#st-shots-msg").textContent = done;
    } catch (err) {
      const f = describeFailure(err);
      if (f.readOnly && shown) {
        editable = false;
        show(shown);
      }
      const m = host.querySelector("#st-shots-msg");
      if (m) m.textContent = f.readOnly ? `${f.what} ${f.todo}` : (err.message ?? "failed");
    }
  };
  await load();
  host.addEventListener("change", (e) => {
    if (e.target.id !== "st-shots-all") return;
    const input = host.querySelector("#st-shots-keep");
    if (input) input.disabled = e.target.checked;
  });
  host.addEventListener("click", (e) => {
    if (e.target.dataset?.retry === "screenshots") return load();
    if (e.target.id === "st-shots-reset") return save(null, "Back to the default.");
    if (e.target.id !== "st-shots-save") return;
    if (host.querySelector("#st-shots-all")?.checked) return save("off", "Keeping every capture.");
    const n = host.querySelector("#st-shots-keep")?.value.trim();
    if (n) return save(n, `Keeping the newest ${n}.`);
  });
}
