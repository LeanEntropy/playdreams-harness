// The Settings page's Owner controls (owner request 2026-12-17, owner-settings.mjs): the fix budget
// (project default and the active feature's own), skipping the template scan, and clearing an open
// review rejection. GET needs the link token; every button needs the page key (only this tab holds
// it; no tool can send it), and applies at once: the owner IS the one deciding, so no approval card.
// A value the owner set in .env (PLAYDREAMS_FIX_BUDGET) wins over the project default here; the
// section says so and its control is read-only. Every server string goes through esc().
import { describeFailure, failurePanel, READ_ONLY_NOTE } from "./settings-view.js";
import { esc } from "./ss-common.js";

export const OWNER_ROUTE = "/api/settings/owner";

const SRC = { env: "set in .env", studio: "set here", default: "built-in default" };
const num = (id, value, max, label, on) =>
  `<input id="${id}" type="number" min="1" max="${esc(String(max))}" step="1" value="${esc(String(value ?? ""))}" aria-label="${esc(label)}" data-action="owner_fix_budget"${on ? "" : " disabled"}>`;
const btn = (id, label, action, extra = "") =>
  `<button class="btn" type="button" id="${id}" data-action="${action}"${extra}>${esc(label)}</button>`;

function fixBudgetPart(f, canEdit) {
  const d = f.default;
  const envNote = d.envOverride
    ? `<p class="st-msg">Set in .env: <code>${esc(d.envVar)}=${esc(String(d.n))}</code> wins over the value here. Change or remove it in .env (or on the Keys page) to use this control.</p>`
    : "";
  const warn = d.warning ? `<p class="st-msg bad" role="alert">${esc(d.warning)}</p>` : "";
  const defEdit = canEdit && !d.envOverride;
  const def = `<div class="st-actions"><label class="st-msg">Project default ${num("st-fix-default", d.studio ?? d.n, f.max, "project fix budget", defEdit)}</label>${defEdit ? ` ${btn("st-fix-default-save", "Save", "owner_fix_budget")} ${btn("st-fix-default-reset", `Built-in (${d.builtIn})`, "owner_fix_budget")}` : ""}</div>`;
  const ft = f.feature;
  const feat = ft
    ? `<div class="st-actions"><label class="st-msg">Feature <b>${esc(ft.id)}</b>: ${esc(String(ft.attempts))} of ${esc(String(ft.budget))} attempts used ${num("st-fix-feature", ft.budget, f.max, `fix budget for ${ft.id}`, canEdit)}</label>${canEdit ? ` ${btn("st-fix-feature-save", "Save", "owner_fix_budget", ` data-feature="${esc(ft.id)}"`)}${ft.override !== null ? ` ${btn("st-fix-feature-reset", "Use the default", "owner_fix_budget", ` data-feature="${esc(ft.id)}"`)}` : ""}` : ""}</div>`
    : '<p class="st-msg">No feature is in flight.</p>';
  return `<h3 class="st-h3">Fix budget</h3><p class="st-msg">Review / visual reject-and-fix attempts a feature gets before Claude stops and asks you. In effect: <strong>${esc(String(d.n))}</strong> (${esc(SRC[d.source] ?? d.source)}).</p>${envNote}${warn}${def}${feat}`;
}

function scanPart(t, canEdit) {
  if (t.status === null) return "";
  const pending = t.status === "pending";
  const env = t.envSkip ? ` <code>${esc(t.envVar)}=skip</code> is set in .env: the first new game file records the skip.` : "";
  const skip =
    pending && t.gated && canEdit
      ? ' <button class="btn" type="button" id="st-scan-skip" data-action="owner_template_skip">Skip the template scan</button>'
      : "";
  return `<h3 class="st-h3">Template scan</h3><div class="st-actions"><span class="st-msg">Status: <b>${esc(t.status)}</b>${t.notes ? ` (${esc(t.notes)})` : ""}.${env}</span>${skip}</div>`;
}

function rejectionsPart(list, canEdit) {
  const rows = list.length
    ? list
        .map(
          (r) =>
            `<div class="st-actions"><span class="st-msg">Feature <b>${esc(r.feature)}</b>: review verdict ${esc(r.verdict ?? "none")}${r.at ? ` · ${esc(r.at)}` : ""}</span>${canEdit ? ` <button class="btn" type="button" data-clear="${esc(r.feature)}" data-action="owner_rejection_clear">Clear rejection</button>` : ""}</div>`,
        )
        .join("")
    : '<p class="st-msg">No open review rejection.</p>';
  return `<h3 class="st-h3">Review rejections</h3><p class="st-msg">A passing re-review closes a rejection; clearing it here is your override, recorded as yours.</p>${rows}`;
}

/** Pure: the section's markup from the GET body. `canEdit` = this tab holds the page key. */
export function renderOwnerSection(v, canEdit) {
  const head = `<h2>Owner controls</h2><p class="st-msg">Only you change these: Claude cannot raise a fix budget, skip the template scan or clear a rejection.</p>`;
  if (!v.ledger) return `${head}<p class="st-msg">No game project yet (run /new-game).</p>`;
  const ro = canEdit ? "" : `<p class="st-msg">${esc(READ_ONLY_NOTE)}</p>`;
  return `${head}${ro}${fixBudgetPart(v.fixBudget, canEdit)}${scanPart(v.templateScan, canEdit)}${rejectionsPart(v.rejections ?? [], canEdit)}<p class="st-msg" id="st-owner-msg" role="status"></p>`;
}

/** Load and wire the section into `host`; `call` is settings.js's authenticated fetch. */
export async function mountOwnerSection(host, call, canEdit) {
  if (!host) return;
  let editable = canEdit;
  let shown = null;
  const show = (v) => {
    host.innerHTML = renderOwnerSection(v, editable);
  };
  const load = async () => {
    try {
      shown = await call(OWNER_ROUTE);
      show(shown);
    } catch (e) {
      host.innerHTML = `<h2>Owner controls</h2>${failurePanel(e, "owner")}`;
    }
  };
  const send = async (body, done) => {
    try {
      shown = await call(OWNER_ROUTE, { body, keyed: true });
      show(shown);
      host.querySelector("#st-owner-msg").textContent = done;
    } catch (err) {
      const f = describeFailure(err);
      if (f.readOnly && shown) {
        editable = false;
        show(shown);
      }
      const m = host.querySelector("#st-owner-msg");
      if (m) m.textContent = f.readOnly ? `${f.what} ${f.todo}` : (err.message ?? "failed");
    }
  };
  await load();
  host.addEventListener("click", (e) => {
    const t = e.target;
    const val = (id) => host.querySelector(id)?.value.trim();
    if (t.dataset?.retry === "owner") return load();
    if (t.id === "st-fix-default-save")
      return send({ action: "fix-budget-default", n: val("#st-fix-default") }, "Default saved.");
    if (t.id === "st-fix-default-reset")
      return send({ action: "fix-budget-default", n: null }, "Back to the built-in default.");
    if (t.id === "st-fix-feature-save")
      return send({ action: "fix-budget", feature: t.dataset.feature, n: val("#st-fix-feature") }, "Saved.");
    if (t.id === "st-fix-feature-reset")
      return send({ action: "fix-budget", feature: t.dataset.feature, n: null }, "Uses the default now.");
    if (t.id === "st-scan-skip") return send({ action: "template-scan-skip" }, "Template scan skipped.");
    if (t.dataset?.clear)
      return send({ action: "rejection-clear", feature: t.dataset.clear }, "Rejection cleared.");
  });
}
