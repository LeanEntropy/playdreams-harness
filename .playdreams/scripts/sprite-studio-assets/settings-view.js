// The Settings page's markup, pure (settings.js wires it): the spend limits, per-model budgets,
// budget requests (Approve / Decline / Delete) and the budget history, plus the one failure panel every Settings error renders as —
// what happened, what to do, and a Retry button; a raw code or internal string is never the only
// text. Every server string goes through esc() before it reaches innerHTML.
import { renderSubnav } from "./keys-view.js";
import { esc, pageHead } from "./ss-common.js";

export const money = (v) => (v === null || v === undefined ? "off" : `$${Number(v).toFixed(2)}`);
const SOURCE = { config: "from config", default: "default", env: "tightened by env" };
export const READ_ONLY_NOTE = "To change limits, open Settings with studio_open (route: settings).";
const REOPEN = "Reopen it from Claude (studio_open).";

/** A failure in the owner's words: { what, todo, readOnly? }. `readOnly`: show the controls locked. */
export function describeFailure(e) {
  const code = e?.code;
  if (code === "NO_SESSION" || code === "BAD_TOKEN")
    return { what: "This tab is not connected to the Studio.", todo: REOPEN };
  if (code === "BAD_PAGE_KEY")
    return { what: "This tab can view Settings but not change them.", todo: READ_ONLY_NOTE, readOnly: true };
  if (code === "STALE_GENERATION")
    return { what: "This tab belongs to an earlier Studio session.", todo: REOPEN };
  if (code === "UNREACHABLE")
    return { what: "The Studio did not answer.", todo: "Check that Claude is still running, then Retry." };
  const detail = typeof e?.message === "string" && e.message && e.message !== code ? `: ${e.message}` : "";
  return {
    what: `Settings could not be loaded${detail}.`,
    todo: `Retry; if it keeps failing, ${REOPEN.charAt(0).toLowerCase()}${REOPEN.slice(1)}`,
  };
}

/** The readable panel for a failure; its Retry button carries data-retry="<retry>". */
export function failurePanel(e, retry) {
  const { what, todo } = describeFailure(e);
  return `<div class="st-error" role="alert"><p><b>${esc(what)}</b></p><p class="st-msg">${esc(todo)}</p><button class="btn" type="button" data-retry="${esc(retry)}" data-local="retry">Retry</button></div>`;
}

// A limit the owner set in .env wins (both ways): its row is read-only and says where to change it.
const srcText = (l) =>
  l.envOverride ? `set in .env (${l.envVar})` : l.source === "env" ? `${SOURCE.env} (${l.envVar})` : SOURCE[l.source];
const ENV_NOTE = (l) => `<div class="st-msg st-env-note">Set in .env: change or remove <code>${esc(l.envVar)}</code> there (or on the Keys page) to edit it here.</div>`;

function limitRow(l, canEdit) {
  const off = l.configured === null;
  const edit = canEdit && !l.envOverride;
  const warn = l.warning ? `<div class="st-msg bad" role="alert">${esc(l.warning)}</div>` : "";
  return `<tr data-key="${esc(l.key)}"${l.envOverride ? ' data-env="1"' : ""}>
  <td><b>${esc(l.label)}</b><div class="st-msg">${esc(l.key)} · default ${money(l.default)}</div>${warn}</td>
  <td><span class="st-val">${money(l.effective)}</span><span class="st-src${l.source === "env" ? " st-src-env" : ""}">${esc(srcText(l))}</span></td>
  <td><input type="number" min="0" max="${esc(l.max)}" step="0.01" aria-label="${esc(l.label)} in dollars" data-action="studio_settings_set" value="${off ? "" : esc(l.configured)}"${off || !edit ? " disabled" : ""}>${
    l.canOff
      ? `<label class="st-off"><input type="checkbox" class="st-off-box" data-action="studio_settings_set"${off ? " checked" : ""}${edit ? "" : " disabled"}> off</label>`
      : ""
  }${l.envOverride ? ENV_NOTE(l) : ""}</td></tr>`;
}

// One model's monthly cap: month-to-date spend, the cap in effect, and its editable value (prefilled,
// $3 by default). Only a changed value is sent on Save (readForm), so defaults stay defaults.
function modelRow(m, canEdit) {
  return `<tr data-model-key="${esc(m.key)}" data-was="${esc(m.configured)}"${m.envOverride ? ' data-env="1"' : ""}>
  <td><b>${esc(m.label)}</b><div class="st-msg">${esc(m.model)} · ${esc(m.kind)}</div></td>
  <td>${money(m.spentUsd)}</td>
  <td><span class="st-val">${money(m.effective)}</span><span class="st-src${m.source === "env" ? " st-src-env" : ""}">${esc(srcText(m))}</span></td>
  <td><input type="number" min="0" max="${esc(m.max)}" step="0.01" aria-label="${esc(m.label)} monthly budget in dollars" data-action="studio_settings_set" value="${esc(m.configured)}"${canEdit && !m.envOverride ? "" : " disabled"}></td></tr>`;
}

function modelTable(rows, canEdit) {
  if (!rows?.length) return "";
  return `<h3 class="st-h3">Per model, per month</h3><p class="st-msg">Each model has its own monthly budget ($3 unless you set one). A job that would pass it is refused before anything is spent.</p>
<table class="st-limits st-models"><thead><tr><th>Model</th><th>This month</th><th>In effect</th><th>Set to</th></tr></thead><tbody>${rows.map((m) => modelRow(m, canEdit)).join("")}</tbody></table>`;
}

// The host words every request and history line (budget-text.mjs: summary, askedByText,
// filedByText, spentText); this page only lays them out. Times show local and relative.
const local = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso ?? "") : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};
/** "in 5 h", "in 40 min", "now" for a future ISO time. */
export function fromNow(iso, now = Date.now()) {
  const min = Math.round((Date.parse(iso) - now) / 60_000);
  if (!Number.isFinite(min) || min <= 0) return "now";
  return min < 90 ? `in ${min} min` : `in ${Math.round(min / 60)} h`;
}

const BTN = (attr, id, label, primary = false) =>
  `<button class="btn${primary ? " primary" : ""}" type="button" ${attr}="${esc(id)}" data-action="budget_decide">${label}</button>`;
function requestRow(r, canEdit) {
  // Terminal code: a one-time code to type in the Claude Code chat (`approve <code>`). It is shown
  // only here, in a node every capture blanks (data-pd-secret), and cleared after its 10 minutes.
  const code = `<button class="btn" type="button" data-code="${esc(r.id)}" data-action="budget_code">Terminal code</button>`;
  const buttons = canEdit
    ? `<span>${BTN("data-approve", r.id, "Approve", true)} ${BTN("data-decline", r.id, "Decline")} ${BTN("data-delete", r.id, "Delete")} ${code}</span>`
    : "";
  const slot = canEdit ? `<div class="st-msg" data-pd-secret data-code-for="${esc(r.id)}"></div>` : "";
  const spent = r.spentText ? `<div class="st-msg">${esc(r.spentText)}</div>` : "";
  return `<div class="st-req"><div class="st-what"><b>${esc(r.summary ?? r.id)}</b>${spent}
<div class="st-msg">${esc(r.askedLabel ?? "Asked by")}: <b>${esc(r.askedByText ?? "not recorded")}</b> · Filed by: ${esc(r.filedByText ?? r.requester ?? "?")}</div>${slot}
<div class="st-msg">Reason: ${esc(r.reason)}</div>
<div class="st-msg">Asked ${esc(local(r.createdAt))} · expires ${esc(fromNow(r.expiresAt))} <span class="st-id" style="opacity:.6;font-size:.85em">${esc(r.id)}</span></div></div>${buttons}</div>`;
}

// How a change was made, in the owner's words.
const HOW = {
  "studio-card": "studio chat card",
  "settings-page": "Settings page",
  "studio-chat": "studio chat",
  "studio-chat-typed": "typed in the studio chat",
  "claude-chat": "terminal prompt",
  terminal: "own terminal",
  request: "request",
  expiry: "expired after 24 h",
};
const EVENT = { approved: "Approved", edited: "Edited", requested: "Requested", declined: "Declined", deleted: "Deleted", expired: "Expired", superseded: "Replaced" };
/** One history line: when · what happened · old → new · asked by · who decided, how. */
export function historyLine(a) {
  const asked = a.askedByText && a.event !== "edited" ? ` · asked by ${a.askedByText}` : "";
  const why = a.event === "requested" && a.reason ? ` · "${a.reason}"` : "";
  const by = a.event === "requested" || a.event === "superseded" ? `filed by ${a.filedByText ?? a.actor ?? "?"}` : `${a.actorText ?? a.actor ?? "?"}, ${HOW[a.route] ?? a.route ?? "?"}`;
  const id = a.requestId ? ` <span class="st-id" style="opacity:.6">${esc(a.requestId)}</span>` : "";
  return `<li data-event="${esc(a.event)}">${esc(local(a.at))} · <b>${esc(EVENT[a.event] ?? a.event)}</b> · ${esc(a.summary ?? "")}${esc(asked)}${esc(why)} · ${esc(by)}${id}</li>`;
}

function historySection(s) {
  const h = s.history ?? [];
  if (!h.length) return '<p class="st-msg">No change recorded yet.</p>';
  const more =
    (s.historyTotal ?? 0) > h.length
      ? `<button class="btn" type="button" id="st-history-more" data-local="history-more">Show more (${h.length} of ${esc(s.historyTotal)})</button>`
      : "";
  return `<ul class="st-log">${h.map(historyLine).join("")}</ul>${more}`;
}

/** The whole page from the GET body; `canEdit` = this tab holds a page key the host accepts. */
export function renderSettings(s, canEdit) {
  const cap = (k) => s.limits.find((l) => l.key === k)?.effective;
  const actions = canEdit
    ? '<button class="btn primary" type="submit" id="st-save" data-action="studio_settings_set">Save</button>'
    : `<span class="st-msg">${esc(READ_ONLY_NOTE)}</span>`;
  return `${renderSubnav("settings")}${pageHead("Settings", "Spend limits for paid generation. Agents cannot raise them: they ask, and you approve here, on the chat card, or by typing <code>approve budget &lt;id&gt;</code> in the Claude Code chat.")}
<section class="st-section" aria-label="spend so far"><h2>Spend so far</h2><div class="st-spend"><span>Today <b>${money(s.spend.dayUsd)}</b> of ${money(cap("perDayUsd"))}</span><span>This month <b>${money(s.spend.monthUsd)}</b> of ${money(cap("monthlyBudgetUsd"))}</span></div></section>
<section class="st-section" aria-label="spend limits"><h2>Spend limits</h2>
<form id="st-form"><table class="st-limits"><thead><tr><th>Limit</th><th>In effect</th><th>Set to</th></tr></thead><tbody>${s.limits.map((l) => limitRow(l, canEdit)).join("")}</tbody></table>${modelTable(s.modelBudgets, canEdit)}
<div class="st-actions">${actions}<span class="st-msg" id="st-msg" role="status"></span></div>
<div id="st-confirm-host"></div></form></section>
<section class="st-section" aria-label="budget requests"><h2>Budget requests</h2><p class="st-msg">Approve applies the change. Decline says no. Delete removes a stale or mistaken request. All three are kept in the history.</p>${s.pending.length ? s.pending.map((r) => requestRow(r, canEdit)).join("") : '<p class="st-msg">No request is waiting.</p>'}</section>
<section class="st-section" aria-label="budget history"><h2>Budget history</h2><p class="st-msg">Every limit change and request outcome, newest first.</p>${historySection(s)}</section>
<section class="st-section" id="st-owner" aria-label="owner controls"></section>
<section class="st-section" id="st-video" aria-label="video"></section>
<section class="st-section" id="st-folders" aria-label="ignored folders"></section>
<section class="st-section" id="st-screenshots" aria-label="screenshots"></section>
<section class="st-section" id="st-viewer" aria-label="3D viewer"></section>
<section class="st-section" aria-label="keys"><h2>Keys</h2><p class="st-msg">Keys moved to their own page: <a href="/art-studio/keys" data-action="studio_navigate" data-tab="keys"><b>Open Keys</b></a>.</p></section>`;
}
