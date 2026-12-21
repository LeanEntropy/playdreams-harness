// The Keys page markup, pure (keys-edit.js wires it): the General · Keys strip, the locked banner,
// the PlayDreams key card (PLAYDREAMS_MCP_TOKEN, the sign-in, PLAYDREAMS_MCP_TOKEN_FILE under
// Advanced), the files strip, the count + filter + New bar, and the foldable groups in the server's
// order (`.env.example` order), Custom Parameters last; inside each sub-section the defined rows come
// first (orderRows). Rows are keys-row-view.js. The view carries
// no value; what the owner sees of one comes only from the page-key `display` body, inside
// data-pd-secret nodes. Every server string goes through esc().
import { NO_FILL } from "./keys-move.js";
import { isDefined, renderRow } from "./keys-row-view.js";
import { esc } from "./ss-common.js";

const PUB_CODE = {
  PUBLISHER_MISSING: "missing",
  PUBLISHER_PATH_REJECTED: "in a place that is not allowed",
  PUBLISHER_PERMISSIONS: "readable by other users (chmod 600 it)",
  PUBLISHER_UNREADABLE: "unreadable",
  PUBLISHER_CHAINED: "declares another publisher file",
  CLIENT_PREFIX_IN_PUBLISHER: "holds client-exposed keys",
};
export const LOCKED_NOTE =
  "Editing is locked in this tab. Run /playdreams-keys in Claude Code to open an editable tab.";
/** The keys the PlayDreams card shows (the key, then its file override under Advanced). */
export const CARD_KEYS = Object.freeze(["PLAYDREAMS_MCP_TOKEN", "PLAYDREAMS_MCP_TOKEN_FILE"]);

/** The General · Keys strip at the top of Settings and Keys. */
export function renderSubnav(active) {
  const link = (tab, label, href) =>
    `<a class="nav-item${tab === active ? " active" : ""}" href="${href}" data-action="studio_navigate" data-tab="${tab}"${tab === active ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<nav class="kp-subnav" aria-label="Settings">${link("settings", "General", "/art-studio/settings")}<span aria-hidden="true">·</span>${link("keys", "Keys", "/art-studio/keys")}</nav>`;
}

/** A row matches the filter by name or description (case-insensitive). */
export function matches(k, filter) {
  const q = String(filter ?? "")
    .trim()
    .toUpperCase();
  return !q || k.key.toUpperCase().includes(q) || String(k.description).toUpperCase().includes(q);
}

/** The rows a group lists (the card's keys are shown in the card instead). */
export function rowsOf(view, groupId) {
  return view.keys.filter((k) => k.group === groupId && !CARD_KEYS.includes(k.key));
}

/**
 * A group's display order: within each sub-section the defined rows (set, set elsewhere, disabled)
 * first, then the undefined ones; each part keeps the server's `.env.example` order.
 */
export function orderRows(rows) {
  const subs = new Map();
  for (const k of rows) {
    const label = k.sub ?? "";
    if (!subs.has(label)) subs.set(label, []);
    subs.get(label).push(k);
  }
  return [...subs.values()].flatMap((r) => [...r.filter(isDefined), ...r.filter((k) => !isDefined(k))]);
}

/** The publisher file is linked and healthy. */
export const pubReady = (view) => {
  const p = view.files.find((f) => f.id === "publisher");
  return Boolean(p?.declared && p.ok);
};

function filesStrip(view, s) {
  const env = view.files.find((f) => f.id === "project");
  const pub = view.files.find((f) => f.id === "publisher") ?? { declared: false };
  const pubText = !pub.declared
    ? "not set up"
    : pub.ok
      ? "linked"
      : (PUB_CODE[pub.code] ?? "not usable");
  let setup = "";
  if (s.canEdit && !(pub.declared && pub.ok))
    setup = s.setupPath
      ? `<div class="st-confirm" role="alert"><span>Create or link the publisher file at the path above? It lives outside this project, and this project's .env will point at it.</span><button class="btn primary" type="button" id="kp-setup-yes" data-action="env_settings">Yes, create and link</button><button class="btn" type="button" data-keys-cancel="1" data-local="cancel">Cancel</button></div>`
      : `<details class="kp-adv"><summary data-local="keys-fold">Set up a publisher file</summary><p class="st-msg">One file for the keys every game of your studio shares. Absolute path, outside your home folder, named <code>.env.publisher</code> or <code>.env.&lt;name&gt;</code>.</p><div class="st-actions"><input type="text" id="kp-setup-path" name="pd-path" ${NO_FILL} data-pd-secret data-local="env-input" aria-label="Publisher file path"> <button class="btn" type="button" id="kp-setup" data-local="keys-setup">Set up or link</button></div></details>`;
  return `<section class="kp-files" aria-label="env files"><span><b>.env</b> ${env?.present ? "present" : "absent"}</span><span><b>Publisher file</b> ${esc(pubText)}</span>${setup}</section>`;
}

function addForm(view, s) {
  if (!s.canEdit || !s.adding) return "";
  const pub = pubReady(view) ? '<option value="publisher">publisher file</option>' : "";
  return `<div class="kp-add"><input type="text" id="kp-add-name" name="pd-name" ${NO_FILL} data-local="env-input" aria-label="New parameter name" placeholder="NEW_PARAMETER"> <input type="text" id="kp-add-value" class="kp-mask" name="pd-value" ${NO_FILL} data-pd-secret data-local="env-input" aria-label="New parameter value" placeholder="value"> <select id="kp-add-file" data-local="env-input" aria-label="File"><option value="project">.env</option>${pub}</select> <button class="btn primary" type="button" id="kp-add" data-action="env_settings">Add parameter</button> <button class="btn" type="button" data-keys-cancel="1" data-local="cancel">Cancel</button></div>`;
}

/** The PlayDreams key card: the key row, the sign-in slot, the key-file override under Advanced. */
function pdCard(view, s) {
  const ctx = { ...s, pubReady: pubReady(view) };
  const [token, file] = CARD_KEYS.map((key) => view.keys.find((k) => k.key === key));
  if (!token) return "";
  const adv = file
    ? `<details class="kp-adv"${s.editing?.key === file.key || s.deleting?.key === file.key ? " open" : ""}><summary data-local="keys-fold">Advanced</summary>${renderRow(file, ctx, s.slots?.[file.key] ?? "")}</details>`
    : "";
  return `<section class="kp-card" id="pd-card" aria-label="PlayDreams key"><div class="kp-card-head"><b>PlayDreams key</b><span class="kp-muted">Unlocks PlayDreams game-design knowledge, assets and templates.</span></div>${renderRow(token, ctx, s.slots?.[token.key] ?? "")}${adv}</section>`;
}

function group(view, g, s) {
  const all = rowsOf(view, g.id);
  const rows = all.filter((k) => matches(k, s.filter));
  const filtering = Boolean(String(s.filter ?? "").trim());
  if (!all.length) return "";
  if (filtering && !rows.length) return "";
  const open = filtering || Boolean(s.open?.[g.id]);
  const set = all.filter((k) => k.active).length;
  const dot = view.missing?.[g.id]?.length
    ? ' <span class="kp-dot" title="a key this project needs is not set" aria-label="needs a key"></span>'
    : "";
  const ctx = { ...s, pubReady: pubReady(view) };
  let body = "";
  let last = null;
  for (const k of orderRows(rows)) {
    const label = k.sub ?? "";
    if (label !== last && label) body += `<div class="kp-sub">${esc(label)}</div>`;
    last = label;
    body += renderRow(k, ctx, s.slots?.[k.key] ?? "");
  }
  const extra = s.groupSlots?.[g.id] ?? "";
  return `<details class="kp-group" id="${esc(g.id)}" data-group="${esc(g.id)}"${open ? " open" : ""}><summary data-local="keys-fold"><b>${esc(g.label)}</b> <span class="kp-count">${set}/${all.length}</span>${dot}</summary>${extra}${body}</details>`;
}

/**
 * The whole page from the GET body. s: { canEdit, display, filter, open: { [groupId]: bool },
 * editing, deleting, adding, setupPath, slots: { [key]: markup }, groupSlots: { [groupId]: markup } }.
 * Groups keep the server's order, which keeps `.env.example`'s: PlayDreams first, Custom last.
 */
export function renderKeysPage(view, s) {
  const banner = s.canEdit
    ? ""
    : `<div class="st-error kp-locked" role="status"><p><b>${esc(LOCKED_NOTE)}</b></p><p class="st-msg">Rows still show which keys are set.</p></div>`;
  const head = `<div class="page-head"><h1>Keys</h1><p class="st-msg">Secrets stay masked to their last 4 characters; agents cannot read or set a key.</p></div>`;
  const listed = view.keys.filter((k) => k.group);
  const total = `<span class="kp-total">${listed.length} keys · ${listed.filter((k) => k.active).length} set</span>`;
  const add = s.canEdit
    ? '<button class="btn" type="button" id="kp-new" data-local="keys-new">+ New</button>'
    : "";
  const bar = `<div class="kp-bar">${total}<input type="search" id="kp-filter" spellcheck="false" data-local="keys-filter" aria-label="Filter keys" placeholder="Filter keys">${add}</div>${addForm(view, s)}`;
  const groups = (view.groups ?? []).map((g) => group(view, g, s)).join("");
  return `${renderSubnav("keys")}${head}${banner}${pdCard(view, s)}${filesStrip(view, s)}${bar}<p class="st-msg" id="kp-msg" role="status"></p><div class="kp-list">${groups}</div>`;
}

/** What studio_state may learn of this page: its route, the open groups, editable or not. */
export function keysPageState(s) {
  return {
    route: "keys",
    open: Object.keys(s.open ?? {}).filter((id) => s.open[id]),
    editable: Boolean(s.canEdit),
  };
}
