// Rename and Move on the Keys page (Keys plan 3.2-3.4): markup for the row (pure) and the click
// wiring keys-edit.js calls. The server reads and writes the value itself, so no value is typed,
// shown or sent here: a rename sends two NAMES, a move a name and two file ids. A move asks first
// and names both files; a collision (DEST_EXISTS, TARGET_HAS_KEY, CASE_CONFLICT) or a half-done
// move (COPIED_NOT_REMOVED) comes back as the server's message, and nothing is retried.
import { esc } from "./ss-common.js";

const NAMES = { project: ".env", publisher: "the publisher file" };
const other = (file) => (file === "project" ? "publisher" : "project");
const envBtn = (label, attrs) =>
  `<button class="btn primary" type="button" data-action="env_settings" ${attrs}>${esc(label)}</button>`;
const localBtn = (label, local, attrs) =>
  `<button class="btn" type="button" data-local="${local}" ${attrs}>${esc(label)}</button>`;
const keyAttrs = (k, file) => `data-key="${esc(k.key)}" data-file="${file}"`;
// Every Keys-page text input: no browser autofill, and no password manager offers to generate or
// save what is typed (Chrome ignores autocomplete="off" on type=password, so no input is one: a
// secret is a text input masked by .kp-mask). Names stay neutral (no key/token/secret/pass words).
export const NO_FILL =
  'autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other"';

/** The Move button on a chip, when the other file may hold the key and does not yet. */
export function moveButton(k, file, { movable }) {
  if (!movable) return "";
  return ` ${localBtn(`Move to ${NAMES[other(file)]}`, "keys-move", `data-keys-move="1" ${keyAttrs(k, file)}`)}`;
}

/** Rename on a chip: one click to the canonical name for an alias, a name editor for a custom key. */
export function renameButton(k, file) {
  if (k.canonical && k.canonical !== k.key)
    return ` ${envBtn(`Rename to ${k.canonical}`, `data-keys-rename-to="${esc(k.canonical)}" ${keyAttrs(k, file)}`)}`;
  if (k.class === "unclassified")
    return ` ${localBtn("Rename", "keys-rename", `data-keys-rename="1" ${keyAttrs(k, file)}`)}`;
  return "";
}

export function moveConfirm(k, file) {
  return `<div class="st-confirm" role="alert"><span>Move ${esc(k.key)} from ${NAMES[file]} to ${NAMES[other(file)]}?</span>${envBtn("Yes, move", `data-keys-move-yes="1" ${keyAttrs(k, file)}`)}${localBtn("Cancel", "cancel", 'data-keys-cancel="1"')}</div>`;
}

export function renameEditor(k, file) {
  return `<div class="kp-edit"><span class="st-msg">New name for ${esc(k.key)} in ${NAMES[file]}</span> <input type="text" class="kp-rename-input" name="pd-name" ${NO_FILL} data-local="rename-input" aria-label="New name for ${esc(k.key)}"> ${envBtn("Rename", `data-keys-rename-save="1" ${keyAttrs(k, file)}`)} ${localBtn("Cancel", "cancel", 'data-keys-cancel="1"')}</div>`;
}

/**
 * One click on the page; true when it was a rename or move control. ctx: { s, show, msg, send,
 * host, nameProblem }. `send(body)` sends a keyed write and redraws.
 */
export function moveRenameClick(t, at, ctx) {
  const d = t.dataset ?? {};
  const { s, show, msg, send, nameProblem } = ctx;
  const clear = { editing: null, deleting: null, moving: null, renaming: null };
  if (d.keysMove) return Object.assign(s, clear, { moving: at }) && show() !== false;
  if (d.keysRename) return Object.assign(s, clear, { renaming: at }) && show() !== false;
  if (d.keysMoveYes) {
    send({ move: { key: at.key, from: at.file, to: other(at.file) }, versions: s.view.version });
    return true;
  }
  if (d.keysRenameTo || d.keysRenameSave) {
    const input = d.keysRenameSave ? t.closest(".kp-edit")?.querySelector(".kp-rename-input") : null;
    const to = d.keysRenameTo ?? (input?.value ?? "").trim();
    const bad = nameProblem(to);
    if (bad) {
      msg(bad);
      return true;
    }
    send({ rename: { file: at.file, from: at.key, to }, version: s.view.version[at.file] });
    return true;
  }
  return false;
}
