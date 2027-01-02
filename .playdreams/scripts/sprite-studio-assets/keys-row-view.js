// One Keys page row, pure markup (keys-edit.js wires it): one dense line per key, like a variables
// table. Monospace NAME with a one-line muted description, the value cell, then the actions: an
// inline Add on a key no file defines, and the ⋮ menu of a defined one (edit, move between .env and
// the publisher file, rename, disable / enable, delete). The value cell is the SERVER's display
// (`********` + last 4 for a secret, the full value for a shown key) inside a data-pd-secret node,
// plus the layer it is active from; unset, the code's default faded ("$5.00 default") or, for a
// secret, a "Get a key" link to the provider page that creates it. There is no reveal and no copy:
// the full value never reaches this page.
// Every value input is data-pd-secret, whatever its type; no input ever carries a value attribute (a
// path editor is prefilled from the display by the controller, after render). Every server string
// goes through esc().
import { foundNote, renderPicker, sourceNote } from "./keys-detect-view.js";
import { moveButton, moveConfirm, NO_FILL, renameButton, renameEditor } from "./keys-move.js";
import { esc } from "./ss-common.js";

export const FILE_NAMES = { project: ".env", publisher: "publisher file" };
const LAYER_NAMES = {
  project: ".env",
  "project-local": ".env.local",
  "main-game": "the main checkout's .env (same folder)",
  "main-game-local": "the main checkout's .env.local (same folder)",
  "main-project": "the main checkout's .env",
  "main-project-local": "the main checkout's .env.local",
  publisher: "the publisher file",
  os: "the OS environment",
};
const SHORT = { project: ".env", publisher: "publisher", os: "OS env", "project-local": ".env.local" };
export const layerName = (src) => LAYER_NAMES[src] ?? src;
const shortName = (src) => SHORT[src] ?? "main checkout";
const EDITABLE = new Set(["project", "publisher"]);
// Layers that win over the publisher file (the resolver's order: project layers, publisher, OS).
const OVER_PUBLISHER = (src) => Boolean(src) && src !== "publisher" && src !== "os";

/** The status text of one key for one file. */
export function statusOf(k, file) {
  const here = has(k, file);
  if (here && k.active === file) return "set";
  if (here && k.active) return `set here, but ${layerName(k.active)} wins`;
  if (k.active) return `set in ${layerName(k.active)}`;
  return "not set";
}

/** The shadow hint for one file, or "". */
export function hintOf(k, file) {
  if (file === "publisher" && has(k, "publisher") && OVER_PUBLISHER(k.active))
    return ".env overrides the publisher file here.";
  return "";
}

/** Whether `file` holds an active line of the key (a blank `KEY=` line counts: it can be deleted). */
export const has = (k, file) => Boolean(k.assignments?.[file] || k.lines?.[file] > 0);
/** Whether `file` holds the key only behind `# disabled: ` (the resolver treats it as unset). */
export const isOff = (k, file) => !has(k, file) && k.disabled?.[file] > 0;
/** The key holds something somewhere: active from any layer, a line in a file, or a disabled line. */
export const isDefined = (k) =>
  Boolean(k.active) || ["project", "publisher"].some((f) => has(k, f) || k.disabled?.[f] > 0);

/**
 * The files a new value may go to (2.3): a publisher-class or custom key to `.env` or the linked
 * publisher file, every other class to `.env`; a client-prefixed name or a deprecated alias to none.
 */
export function targetsOf(k, pubReady) {
  if (k.clientExposed || (k.canonical && k.canonical !== k.key)) return [];
  if ((k.class === "publisher" || k.class === "unclassified") && pubReady)
    return ["project", "publisher"];
  return ["project"];
}

/** The label of a Set on a file with no assignment: what it will do. */
export function addLabel(k, file) {
  if (file === "project") return "Add to .env";
  return OVER_PUBLISHER(k.active)
    ? `Add to publisher file (won't take effect: ${layerName(k.active)} wins)`
    : "Add to publisher file";
}

// Every button spells its parity mark in its own tag: a write (env_settings) or a page-local one.
const envBtn = (label, attrs) =>
  `<button class="btn primary" type="button" data-action="env_settings" ${attrs}>${esc(label)}</button>`;
const localBtn = (label, local, attrs) =>
  `<button class="btn" type="button" data-local="${local}" ${attrs}>${esc(label)}</button>`;
// A one-click write in the ⋮ menu (disable / enable): no confirm, the server re-reads the line.
const writeBtn = (label, attrs) =>
  `<button class="btn" type="button" data-action="env_settings" ${attrs}>${esc(label)}</button>`;
const keyAttrs = (k, file) => `data-key="${esc(k.key)}" data-file="${file}"`;
const muted = (text, title = "") =>
  `<span class="kp-muted"${title ? ` title="${esc(title)}"` : ""}>${esc(text)}</span>`;

/**
 * The editor for one key in one file. A secret or custom key: an empty masked text input, always. An
 * unset path key with detected candidates: the picker and the chosen candidate's source.
 */
export function renderEditor(k, file, ctx = {}) {
  const cands = !k.active && !k.secret ? ctx.candidates?.[k.key] : null;
  const pick = ctx.editing?.pick ?? 0;
  const detected = cands?.length ? `${cands.length > 1 ? renderPicker(k.key, cands, pick) : ""}${sourceNote(cands, pick)}` : "";
  const mask = k.secret ? " kp-mask" : "";
  const short = k.secret
    ? '<p class="st-msg">Under 8 characters? The output filter cannot guard a value that short.</p>'
    : "";
  return `<div class="kp-edit"><span class="st-msg">New value for ${esc(k.key)} in ${FILE_NAMES[file]}</span> <input type="text" class="st-env-input${mask}" name="pd-value" ${NO_FILL} data-pd-secret data-local="env-input" aria-label="New value for ${esc(k.key)}"> ${envBtn("Save", `data-keys-save="1" ${keyAttrs(k, file)}`)} ${localBtn("Cancel", "cancel", 'data-keys-cancel="1"')}${short}${detected}</div>`;
}

function deleteConfirm(k, file) {
  const more = (k.lines?.[file] ?? 1) - 1;
  const extra = more > 0 ? ` …and ${more} more line${more === 1 ? "" : "s"} of it` : "";
  return `<div class="st-confirm" role="alert"><span>Delete ${esc(k.key)} from ${FILE_NAMES[file]}?${extra}</span>${envBtn("Yes, delete", `data-keys-delete-yes="1" ${keyAttrs(k, file)}`)}${localBtn("Cancel", "cancel", 'data-keys-cancel="1"')}</div>`;
}

/**
 * The value cell: what each editable file holds (server display) and where the key is active from;
 * a disabled line's value muted with a "disabled" tag; unset, the default muted, else empty.
 */
export function valueCell(k, ctx = {}) {
  const files = ["project", "publisher"].filter((f) => has(k, f));
  const off = ["project", "publisher"].filter((f) => isOff(k, f)).map((f) => {
    const text = ctx.display?.disabled?.[f]?.[k.key];
    const shown = text === undefined ? "" : `<code class="st-env-val kp-off" data-pd-secret>${esc(text)}</code>`;
    return `<span class="kp-v">${shown}<span class="kp-src kp-src-off" title="Disabled in ${esc(layerName(f))}: treated as unset">disabled · ${shortName(f)}</span></span>`;
  });
  if (files.length) {
    const parts = files.map((f) => {
      const text = ctx.display?.[f]?.[k.key];
      const shown = text === undefined ? muted("set") : `<code class="st-env-val" data-pd-secret>${esc(text)}</code>`;
      const tag =
        k.active === f
          ? `<span class="kp-src" title="Active from ${esc(layerName(f))}">${shortName(f)}</span>`
          : `<span class="kp-src kp-src-warn" title="${esc(statusOf(k, f))}">${shortName(f)} · ${esc(shortName(k.active))} wins</span>`;
      return `<span class="kp-v">${shown}${tag}</span>`;
    });
    return `<div class="kp-val">${parts.join("")}${off.join("")}</div>`;
  }
  if (off.length && !k.active) return `<div class="kp-val">${off.join("")}</div>`;
  if (k.active && !EDITABLE.has(k.active))
    return `<div class="kp-val">${muted(`set in ${layerName(k.active)}`, `Set in ${layerName(k.active)}: change it there.`)}</div>`;
  const tail = off.join("");
  const def = k.defaultText ?? k.default;
  // A default inherited from another key (the share switches, off while telemetry is off) says why.
  const note = k.defaultNote ? ` <span class="kp-default-note">${esc(k.defaultNote)}</span>` : "";
  if (def != null)
    return `<div class="kp-val"><span class="kp-default" title="The value used while it is not set">${esc(def)} <span class="kp-default-tag">default</span>${note}</span>${tail}</div>`;
  if (k.keyUrl && !tail)
    return `<div class="kp-val"><a class="kp-getkey" href="${esc(k.keyUrl)}" target="_blank" rel="noopener noreferrer" title="Opens the provider page where you create this key">Get a key</a></div>`;
  return `<div class="kp-val">${tail}</div>`;
}

/** The file an undefined key's inline Add writes to (a publisher key: a linked publisher file). */
export function addTarget(k, pubReady) {
  const t = targetsOf(k, pubReady);
  return k.class === "publisher" && t.includes("publisher") ? "publisher" : (t[0] ?? null);
}

/** The inline Add of a key no file defines (editable tab only); "" otherwise. */
export function addButton(k, ctx) {
  if (!ctx.canEdit || isDefined(k)) return "";
  const f = addTarget(k, ctx.pubReady);
  if (!f) return "";
  return `<button class="btn kp-add-btn" type="button" data-local="keys-edit" data-keys-edit="1" ${keyAttrs(k, f)} title="${esc(addLabel(k, f))}">Add</button>`;
}

/** The ⋮ menu's items for one key; "" when there is nothing to do (or the tab is locked). */
export function menuItems(k, ctx) {
  if (!ctx.canEdit) return "";
  const files = ["project", "publisher"].filter((f) => has(k, f));
  const items = [];
  for (const f of files) {
    const there = f === "project" ? "publisher" : "project";
    if (targetsOf(k, true).includes(f))
      items.push(localBtn(`Edit in ${FILE_NAMES[f]}`, "keys-edit", `data-keys-edit="1" ${keyAttrs(k, f)}`));
    items.push(moveButton(k, f, { movable: targetsOf(k, ctx.pubReady).includes(there) && !has(k, there) }).trim());
    items.push(renameButton(k, f).trim());
    items.push(writeBtn(`Disable in ${FILE_NAMES[f]}`, `data-keys-disable="1" ${keyAttrs(k, f)}`));
    items.push(localBtn(`Delete from ${FILE_NAMES[f]}`, "keys-delete", `data-keys-delete="1" ${keyAttrs(k, f)}`));
  }
  for (const f of ["project", "publisher"].filter((x) => isOff(k, x))) {
    if (!k.clientExposed && !(k.canonical && k.canonical !== k.key))
      items.push(writeBtn(`Enable in ${FILE_NAMES[f]}`, `data-keys-enable="1" ${keyAttrs(k, f)}`));
    items.push(localBtn(`Delete from ${FILE_NAMES[f]}`, "keys-delete", `data-keys-delete="1" ${keyAttrs(k, f)}`));
  }
  // An undefined key's inline Add covers its default file; the menu offers only the other one.
  const inline = isDefined(k) ? null : addTarget(k, ctx.pubReady);
  for (const f of targetsOf(k, ctx.pubReady).filter((x) => !has(k, x) && !isOff(k, x) && x !== inline))
    items.push(localBtn(addLabel(k, f), "keys-edit", `data-keys-edit="1" ${keyAttrs(k, f)}`));
  return items.filter(Boolean).join("");
}

function menu(k, ctx) {
  const items = menuItems(k, ctx);
  const add = addButton(k, ctx);
  // No menu: an empty slot where the ⋮ would be keeps every Add in one column.
  if (!items) return `<div class="kp-act">${add}${add ? '<span class="kp-more-gap"></span>' : ""}</div>`;
  return `<div class="kp-act">${add}<details class="kp-more"><summary data-local="keys-menu" aria-label="Actions for ${esc(k.key)}" title="Actions">⋮</summary><div class="kp-menu" role="menu">${items}</div></details></div>`;
}

/**
 * One row. ctx: { canEdit, pubReady, display, editing, deleting, moving, renaming } (each
 * { key, file }). `slot`: extra markup under the row (the PlayDreams card's sign-in host).
 */
export function renderRow(k, ctx, slot = "") {
  const badges = [];
  if (k.clientExposed)
    badges.push('<span class="st-badge st-badge-warn">ships in client JavaScript</span>');
  const alias = k.canonical && k.canonical !== k.key;
  if (alias) badges.push(`<span class="st-badge st-badge-warn" title="rename it to ${esc(k.canonical)}">deprecated name: rename it to ${esc(k.canonical)}</span>`);
  const hint = k.hint ? `<span class="kp-hint">${esc(k.hint)}</span>` : "";
  const desc = (k.description ? `<span class="kp-desc" title="${esc(k.description)}">${esc(k.description)}</span>` : "") + hint;
  const notes = ctx.canEdit && !k.active && ctx.editing?.key !== k.key ? foundNote(ctx.candidates?.[k.key]) : "";
  const ed = ctx.editing;
  const dl = ctx.deleting;
  let below = "";
  if (ctx.canEdit && ed?.key === k.key) below = renderEditor(k, ed.file, ctx);
  else if (ctx.canEdit && dl?.key === k.key) below = deleteConfirm(k, dl.file);
  else if (ctx.canEdit && ctx.moving?.key === k.key) below = moveConfirm(k, ctx.moving.file);
  else if (ctx.canEdit && ctx.renaming?.key === k.key) below = renameEditor(k, ctx.renaming.file);
  const extra = notes || below || slot ? `<div class="kp-below">${notes}${below}${slot}</div>` : "";
  const offRow = !k.active && ["project", "publisher"].some((f) => isOff(k, f));
  return `<div class="kp-row${offRow ? " kp-row-off" : ""}" data-env-key="${esc(k.key)}" id="env-${esc(k.key)}"><div class="kp-name"><code class="kp-key">${esc(k.key)}</code>${badges.join("")}${desc}</div>${valueCell(k, ctx)}${menu(k, ctx)}${extra}</div>`;
}
