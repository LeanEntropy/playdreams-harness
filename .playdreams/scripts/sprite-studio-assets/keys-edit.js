// The Keys page's wiring: load the value-free view, fetch the owner's display (page key only), and
// set / edit / delete one key in one file. Every write goes to ENV_ROUTE with the page key; no MCP
// tool writes a key (owner-only). A typed value lives only in its input until Save sends it, and the
// input is emptied before anything else runs; nothing here logs, and no value is written into
// markup (a path editor is prefilled through the input's .value, inside a data-pd-secret node).
import { moveRenameClick } from "./keys-move.js";
import { keysPageState, LOCKED_NOTE, renderKeysPage } from "./keys-view.js";
import { failurePanel } from "./settings-view.js";

export const ENV_ROUTE = "/api/settings/env";
const KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
// The client prefixes of lib/env-keys.mjs CLIENT_PREFIXES (the server checks them again).
const CLIENT_RE = /^(VITE_|NEXT_PUBLIC_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_|STORYBOOK_|SNOWPACK_PUBLIC_)/;
const OPEN_KEY = "ss.keys.open";

/** The save note for requiresEnv MCP servers the saved key gates: recompose .mcp.json, then restart. */
export function recomposeNote(names) {
  if (!names?.length) return "";
  return ` ${names.join(", ")} needs this key: run node .playdreams/scripts/mcp-build.mjs, then restart Claude Code.`;
}

/** What a save answer tells the owner: duplicates, reconnects, a rebuild. */
export function saveNote(r) {
  const restart = r.restart?.length ? ` Reconnect ${r.restart.join(", ")} with /mcp to pick it up.` : "";
  const dup = r.duplicates?.length ? ` ${r.duplicates.join(", ")} also appear further down the file; the first one counts.` : "";
  return `Saved.${dup}${restart}${recomposeNote(r.recompose)}`;
}

/** A new parameter's name, checked as the server will: an error text, or "". */
export function nameProblem(key) {
  if (!KEY_RE.test(key)) return "A name is A-Z, 0-9 and _, starting with a letter or _.";
  if (CLIENT_RE.test(key)) return "That prefix ships in client JavaScript: pick another name.";
  return "";
}

/**
 * The owner's display text per file and key (masked by the SERVER; the page never builds a mask
 * from what was typed). Page-key tabs only; null when locked or refused.
 */
export async function fetchDisplay(call, editable) {
  if (!editable) return null;
  try {
    return (await call(ENV_ROUTE, { body: { display: true }, keyed: true }))?.display ?? null;
  } catch {
    return null;
  }
}

/** Open groups from this viewer's last visit (default: PlayDreams open), then the deep link. */
export function initialOpen(hash, view, stored) {
  const open = stored && typeof stored === "object" ? { ...stored } : { playdreams: true };
  const env = /^#env-([A-Za-z_][A-Za-z0-9_]{0,63})$/.exec(hash ?? "");
  const gid = env ? view.keys.find((k) => k.key === env[1])?.group : /^#([a-z]+)$/.exec(hash ?? "")?.[1];
  if (gid && (view.groups ?? []).some((g) => g.id === gid)) open[gid] = true;
  return { open, filter: env?.[1] ?? "" };
}

function readOpen() {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(OPEN_KEY) ?? "null");
  } catch {
    return null;
  }
}
function writeOpen(open) {
  try {
    globalThis.localStorage?.setItem(OPEN_KEY, JSON.stringify(open));
  } catch {}
}

/**
 * Wire the page into `host`. `call` is studio-call.js's fetch; `canEdit()` is read after the first
 * load (the page key arrives with the session). hooks: { slots(state), afterRender(host, state),
 * afterSave(file, keys) } for the PlayDreams row and path detection.
 */
export async function mountKeys(host, call, canEdit, hooks = {}) {
  // candidates: detected paths, in this page's memory only (never cached, never reported).
  const s = { canEdit: false, view: null, display: null, candidates: {}, filter: "", open: {}, editing: null, deleting: null, setupPath: null };
  globalThis.ssPageState = () => keysPageState(s);
  const msg = (text) => {
    const m = host.querySelector("#kp-msg");
    if (m) m.textContent = text;
  };
  const show = (note = "") => {
    host.innerHTML = renderKeysPage(s.view, { ...s, ...(hooks.slots?.(s) ?? {}) });
    const f = host.querySelector("#kp-filter");
    if (f) f.value = s.filter;
    const ed = s.editing;
    const k = ed && s.view.keys.find((x) => x.key === ed.key);
    // A path or other shown key starts from its current value; a secret never does.
    if (k && !k.secret) {
      const input = host.querySelector(".kp-edit .st-env-input");
      const current = s.display?.[ed.file]?.[k.key];
      if (input) input.value = ed.prefill ?? current ?? "";
    }
    hooks.afterRender?.(host, s);
    msg(note);
  };
  const load = async (note = "") => {
    try {
      s.view = await call(ENV_ROUTE);
      s.canEdit = Boolean(canEdit());
      s.display = await fetchDisplay(call, s.canEdit);
      show(note);
    } catch (e) {
      host.innerHTML = `<h1>Keys</h1>${failurePanel(e, "keys")}`;
    }
  };
  const failed = (err) => {
    if (err.code === "BAD_PAGE_KEY") {
      Object.assign(s, { canEdit: false, display: null, editing: null, deleting: null });
      return show(LOCKED_NOTE);
    }
    if (err.code === "FILE_CHANGED") return load("The file changed meanwhile: the list is reloaded, try again.");
    if (err.code === "CREATED_NOT_LINKED") return msg("Created but not linked. Press Yes, create and link again to link it.");
    if (err.code === "COPIED_NOT_REMOVED") return load(`${err.message} The list is reloaded: delete the old copy with its own Delete.`);
    msg(err.message || "That did not work.");
  };
  // One keyed write (set / delete, or a rename / move body); the view and display are refetched.
  const send = async (body, file, keys) => {
    try {
      const r = await call(ENV_ROUTE, { body, keyed: true });
      Object.assign(s, { view: r, editing: null, deleting: null, moving: null, renaming: null, adding: false });
      s.display = await fetchDisplay(call, s.canEdit);
      show(saveNote(r));
      hooks.afterSave?.(file, keys);
    } catch (err) {
      failed(err);
    }
  };
  const write = (file, changes) =>
    send({ file, version: s.view.version[file], changes }, file, changes.map((c) => c.key));
  // Path autofill (3.6): candidates for unset path keys (or a group's, on Detect). Never saves.
  const detect = async (groupId) => {
    if (!s.canEdit) return;
    const keys = s.view.keys.filter((k) => k.kind === "path" && (groupId ? k.group === groupId : !k.active)).map((k) => k.key);
    if (!keys.length) return;
    try {
      const r = await call(ENV_ROUTE, { body: { detect: { keys } }, keyed: true });
      s.candidates = { ...s.candidates, ...(r.candidates ?? {}) };
      const n = Object.values(r.candidates ?? {}).reduce((a, l) => a + l.length, 0);
      show(groupId ? `Detection found ${n} ${n === 1 ? "path" : "paths"}: nothing is saved until you press Save.` : "");
    } catch (err) {
      if (groupId) failed(err);
    }
  };
  const editAt = (at) => {
    const k = s.view.keys.find((x) => x.key === at.key);
    const first = !k?.active ? s.candidates[at.key]?.[0] : null;
    return first ? { ...at, pick: 0, prefill: first.path } : at;
  };
  const setup = async () => {
    try {
      const r = await call(ENV_ROUTE, { body: { setupPublisher: { path: s.setupPath }, versions: s.view.version }, keyed: true });
      Object.assign(s, { view: r, setupPath: null });
      s.display = await fetchDisplay(call, s.canEdit);
      show(r.created ? "Publisher file created and linked." : "Publisher file linked.");
    } catch (err) {
      failed(err);
    }
  };
  await load();
  if (s.view) {
    const deep = initialOpen(globalThis.location?.hash, s.view, readOpen());
    Object.assign(s, deep);
    show();
    detect();
    const hash = globalThis.location?.hash ?? "";
    if (hash.length > 1) host.querySelector(hash.replace(/[^#A-Za-z0-9_-]/g, ""))?.scrollIntoView?.({ block: "start" });
  }
  host.addEventListener("input", (e) => {
    if (e.target.id !== "kp-filter") return;
    s.filter = e.target.value;
    show();
    const f = host.querySelector("#kp-filter");
    f?.focus?.();
    f?.setSelectionRange?.(s.filter.length, s.filter.length);
  });
  host.addEventListener(
    "toggle",
    (e) => {
      const id = e.target?.dataset?.group;
      if (!id || String(s.filter).trim()) return;
      s.open = { ...s.open, [id]: e.target.open };
      writeOpen(s.open);
    },
    true,
  );
  host.addEventListener("click", (e) => {
    const t = e.target;
    const d = t.dataset ?? {};
    // One ⋮ menu open at a time: a click anywhere else closes the others.
    for (const m of host.querySelectorAll?.("details.kp-more[open]") ?? [])
      if (!m.contains?.(t)) m.open = false;
    if (t.id === "kp-new") {
      Object.assign(s, { adding: true, editing: null, deleting: null, moving: null, renaming: null });
      show();
      return host.querySelector("#kp-add-name")?.focus?.();
    }
    const at = d.key ? { key: d.key, file: d.file === "publisher" ? "publisher" : "project" } : null;
    if (d.retry === "keys") return load();
    if (d.keysCancel) {
      for (const i of host.querySelectorAll("input[data-pd-secret]")) i.value = "";
      Object.assign(s, { editing: null, deleting: null, moving: null, renaming: null, setupPath: null, adding: false });
      return show();
    }
    if (at && moveRenameClick(t, at, { s, show, msg, nameProblem, send: (b) => send(b, at.file, [at.key]) })) return;
    if (d.keysEdit) return Object.assign(s, { editing: editAt(at), deleting: null }) && show();
    if (d.keysDetect) return detect(d.keysDetect);
    if (d.pick !== undefined && s.editing?.key === d.key) {
      const pick = Number(d.pick);
      const c = s.candidates[d.key]?.[pick];
      s.editing = { ...s.editing, pick: c ? pick : -1, prefill: c ? c.path : "" };
      return show();
    }
    if (d.keysDelete) return Object.assign(s, { deleting: at, editing: null }) && show();
    if (d.keysDeleteYes) return write(at.file, [{ key: at.key, op: "delete" }]);
    if (d.keysDisable) return write(at.file, [{ key: at.key, op: "disable" }]);
    if (d.keysEnable) return write(at.file, [{ key: at.key, op: "enable" }]);
    if (d.keysSave) {
      const input = t.closest(".kp-edit")?.querySelector(".st-env-input");
      const value = input?.value ?? "";
      if (input) input.value = "";
      // A detected path saved as proposed: the audit row records its source label, never the path.
      const c = s.editing?.pick >= 0 ? s.candidates[at.key]?.[s.editing.pick] : null;
      const why = c && c.path === value ? { source: "detected", label: c.source } : {};
      return write(at.file, [{ key: at.key, op: "set", value, ...why }]);
    }
    if (t.id === "kp-add") {
      const name = host.querySelector("#kp-add-name");
      const val = host.querySelector("#kp-add-value");
      const key = (name?.value ?? "").trim();
      const value = val?.value ?? "";
      if (val) val.value = "";
      const bad = nameProblem(key);
      if (bad) return msg(bad);
      const file = host.querySelector("#kp-add-file")?.value === "publisher" ? "publisher" : "project";
      return write(file, [{ key, op: "set", value }]);
    }
    if (t.id === "kp-setup") {
      const p = (host.querySelector("#kp-setup-path")?.value ?? "").trim();
      if (!p) return msg("Type the publisher file's absolute path.");
      s.setupPath = p;
      return show();
    }
    if (t.id === "kp-setup-yes") return setup();
  });
  return { state: s, show, load };
}
