// The Studio tab's edit target (plan 2026-11-18 §10): where THIS browser tab's checkout-class writes
// land. Per tab, never server state, never inferred from the version on screen. Where it comes from:
//   1. `?edit=<checkoutId>` (studio_open({ workdir }) / studio.mjs open), consumed from the address;
//   2. this tab's own sessionStorage record (bound to window.name, so a tab the browser opened with
//      a copy of another tab's sessionStorage does not inherit it), in memory when storage fails;
//   3. else none: the first write refused with 409 EDIT_TARGET_REQUIRED asks once (in-page picker),
//      unless `studio.defaultEditDestination` is "main" or the main project is the only checkout:
//      then the primary working tree, never after the tab's own target vanished (it re-asks).
// ss-common's apiFetch sends it as X-PD-Edit-Target on every write and retries a refused write.
//
// Page API (studio-ui.js installs it on every page):
//   getTarget() → { checkoutId, label } | null
//   ensureTarget(reason) → Promise<{ checkoutId, label }>  (asks when none; rejects CANCELLED)
//   changeTarget(reason) → Promise<target | null>           (the picker again; Cancel keeps it)
//   onTargetChange(fn(target)) → unsubscribe
//   confirmOverwrite(files, label?) → Promise<boolean>     (in-page panel)
//   mountSavesTo(el)                                       ("Saves to: <label> · Change" in el)
import { openOverwrite, openPicker, renderSavesTo } from "./gallery-target-view.js";
import { ApiError, apiFetch, setEditTargetHook } from "./ss-common.js";

export const EDIT_KEY = "ss.editTarget";
export const CANCELLED = "EDIT_TARGET_CANCELLED";
export const CHECKOUT_ID_RE = /^w-(main|[0-9a-f]{12})$/;
const validId = (v) => typeof v === "string" && CHECKOUT_ID_RE.test(v);

function safe(fn) {
  try {
    return fn();
  } catch {
    return null;
  }
}

/** What a request path is for, in the picker's "Needed to …" line. */
function reasonOf(path) {
  const p = String(path ?? "");
  if (/^export\//.test(p)) return "export";
  if (/sheet\/save/.test(p)) return "save the edited sheet";
  if (/approve/.test(p)) return "approve";
  if (/reclean/.test(p)) return "re-clean";
  if (/import/.test(p)) return "import";
  return "save";
}

/**
 * createEditTarget({ search, storage, tabName, fetchTargets, pick, replaceSearch }) → the state of
 * one tab. `fetchTargets()` → { targets, defaultEdit }; `pick(targets, reason)` → id | null.
 */
export function createEditTarget({ search = "", storage, tabName, fetchTargets, pick, replaceSearch }) {
  const subs = new Set();
  let cur = null;
  let pending = null;
  let known = null;
  // The tab's target vanished (a refused write or a refresh): never auto-select, always re-ask.
  let lost = false;
  const emit = () => {
    for (const fn of [...subs]) safe(() => fn(cur));
  };
  const save = () =>
    safe(() =>
      cur
        ? storage?.setItem(EDIT_KEY, JSON.stringify({ tab: tabName(), id: cur.checkoutId }))
        : storage?.removeItem(EDIT_KEY),
    );
  const set = (t) => {
    cur = t ? { checkoutId: t.checkoutId, label: t.label ?? null } : null;
    save();
    emit();
    return cur;
  };
  const fromList = (t) => ({ checkoutId: t.checkoutId, label: t.primary ? "Main project" : (t.label ?? null) });

  const q = new URLSearchParams(search);
  const linked = q.get("edit");
  if (q.has("edit")) {
    q.delete("edit");
    const rest = q.toString();
    safe(() => replaceSearch?.(rest ? `?${rest}` : ""));
  }
  if (validId(linked)) set({ checkoutId: linked });
  else {
    const rec = safe(() => JSON.parse(storage?.getItem(EDIT_KEY) ?? "null"));
    if (rec && rec.tab === tabName() && validId(rec.id)) cur = { checkoutId: rec.id, label: null };
  }

  async function load() {
    const r = await fetchTargets();
    known = { targets: Array.isArray(r?.targets) ? r.targets : [], defaultEdit: r?.defaultEdit ?? null };
    return known;
  }
  const choose = async (reason) => {
    const { targets } = await load();
    const id = await pick(targets, reason);
    const t = targets.find((x) => x.checkoutId === id);
    if (t) lost = false;
    return t ? set(fromList(t)) : null;
  };
  const drop = () => {
    lost = true;
    return set(null);
  };
  // Main without asking: the config says so, or it is the only checkout (no worktree at all).
  const autoMain = ({ targets, defaultEdit }) => {
    if (lost) return null;
    const main = targets.find((t) => t.primary);
    return main && (defaultEdit === "main" || targets.length === 1) ? main : null;
  };

  function ensure(reason) {
    if (cur) return Promise.resolve(cur);
    pending ??= (async () => {
      const main = autoMain(await load());
      if (main) return set(fromList(main));
      const t = await choose(reason);
      if (!t) throw new ApiError(0, CANCELLED, "no save destination was chosen for this tab");
      return t;
    })().finally(() => {
      pending = null;
    });
    return pending;
  }

  return {
    get: () => cur,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    /** Re-read the picker data: fills the label, drops a target that no longer exists. */
    async refresh() {
      const { targets } = await load();
      if (!cur) return cur;
      const t = targets.find((x) => x.checkoutId === cur.checkoutId);
      return t ? set(fromList(t)) : drop();
    },
    /** Target main up front when ensure() would (config "main", or main is the only checkout). */
    async applyDefault() {
      if (cur) return cur;
      const main = autoMain(known ?? (await load()));
      return main && !cur ? set(fromList(main)) : cur;
    },
    ensure,
    /** The picker again; Cancel keeps the current target. */
    async change(reason) {
      return (await choose(reason)) ?? cur;
    },
    clear: () => set(null),
    /** ss-common's apiFetch hook. */
    hook: {
      current: () => cur?.checkoutId ?? null,
      ensure: async (path) => (await ensure(reasonOf(path))).checkoutId,
      invalid: (id) => {
        if (cur?.checkoutId === id) drop();
      },
    },
  };
}

// ---- this tab's one instance (browser) ----
let tabState = null;

/** window.name ties the sessionStorage record to this tab; minted once per tab. */
function windowName() {
  const w = globalThis.window;
  if (!w || typeof w.name !== "string") return "";
  if (!w.name) w.name = `ss-${globalThis.crypto.getRandomValues(new Uint32Array(2)).join("")}`;
  return w.name;
}

/** studio-ui.js calls this once per page with its store (route state `edit` follows the target). */
export function installEditTarget(store) {
  if (tabState) return tabState;
  const loc = globalThis.location;
  tabState = createEditTarget({
    search: loc?.search ?? "",
    storage: safe(() => globalThis.sessionStorage),
    tabName: windowName,
    fetchTargets: () => apiFetch("gallery/targets"),
    pick: (targets, reason) => openPicker(targets, reason),
    replaceSearch: (s) => globalThis.history?.replaceState(null, "", `${loc.pathname}${s}${loc.hash ?? ""}`),
  });
  setEditTargetHook(tabState.hook);
  const sync = (t) => store?.dispatch({ type: "edit", id: t?.checkoutId ?? null });
  sync(tabState.get());
  tabState.subscribe(sync);
  // A rendered page fills the label (or drops a vanished target) and applies the config default.
  if (globalThis.document?.body) (tabState.get() ? tabState.refresh() : tabState.applyDefault()).catch(() => {});
  return tabState;
}
const state = () => tabState ?? installEditTarget(null);

export const getTarget = () => state().get();
export const ensureTarget = (reason = "save") => state().ensure(reason);
export const changeTarget = (reason = "save") => state().change(reason);
export const onTargetChange = (fn) => state().subscribe(fn);
export const confirmOverwrite = (files, label = getTarget()?.label) => openOverwrite(files, label);

/** "Saves to: <label>" with Change, kept current, at the start of `el`. */
export function mountSavesTo(el) {
  if (!el) return;
  const host = document.createElement("span");
  host.className = "et-host";
  el.prepend(host);
  const paint = (t) => {
    host.innerHTML = renderSavesTo(t);
  };
  const off = state().subscribe((t) => (host.isConnected ? paint(t) : off()));
  paint(getTarget());
  host.addEventListener("click", (e) => {
    if (e.target.closest("[data-et-change]")) changeTarget().catch(() => {});
  });
}
