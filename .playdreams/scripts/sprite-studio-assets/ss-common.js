// Shared by every Sprite Studio page script. Browser-safe ESM with no DOM access at import time.
export const TOKEN_HEADER = "X-Sprite-Studio-Token";

export function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * The one compact page header every studio page opens with: a single tinted row holding the title,
 * the subtitle as muted text that truncates (its full text is the tooltip) and the page's actions
 * at the right end. `sub` and `actions` are trusted markup the page builds; the title is escaped.
 */
export function pageHead(title, sub = "", actions = "") {
  const tip = sub.replace(/<[^>]*>/g, "").replace(/"/g, "&quot;");
  const subHtml = sub ? `<p class="screen-sub" title="${tip}">${sub}</p>` : "";
  const act = actions ? `<div class="ph-actions">${actions}</div>` : "";
  return `<header class="screen-head"><h1 class="screen-title">${esc(title)}</h1>${subHtml}${act}</header>`;
}

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    // The whole error body (e.g. OVERWRITE_NEEDS_CONFIRM's `files`), when the server sent one.
    if (details !== undefined) this.details = details;
  }
}

// In the page's memory only, never in anything the browser saves (sprite-studio-shell.mjs).
export const sessionToken = () => globalThis.SS_PAGE?.linkToken ?? "";

// The tab's edit target (gallery-target.js installs the hook): its checkout id rides on every write
// request as X-PD-Edit-Target, and a write refused for want of one opens the picker and retries.
export const EDIT_TARGET_HEADER = "X-PD-Edit-Target";
let editHook = null;
/** hook = { current() → id | null, ensure(path) → Promise<id>, invalid(id) }, or null. */
export const setEditTargetHook = (hook) => {
  editHook = hook;
};
/** The header object for a write this tab sends outside apiFetch ({} with no target). */
export const editTargetHeaders = () => {
  const id = editHook?.current?.();
  return id ? { [EDIT_TARGET_HEADER]: id } : {};
};

export function requestInit({ method = "GET", body, ifMatch, token, pageKey, editTarget, background }) {
  const headers = { [TOKEN_HEADER]: token ?? "" };
  // The page's own quiet polling: never counted as a user action that halts the art scan.
  if (background) headers["x-pd-background"] = "1";
  if (pageKey) headers["x-pd-page-key"] = pageKey;
  if (editTarget) headers[EDIT_TARGET_HEADER] = editTarget;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (ifMatch !== undefined) headers["If-Match"] = String(ifMatch);
  return { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), cache: "no-store" };
}

export async function readJsonResponse(res) {
  // A body that will not parse is its OWN fact, not an empty success: swallowing it to `{}` makes a
  // truncated or non-JSON 200 indistinguishable from a real empty payload. Keep them apart.
  let json;
  try {
    json = await res.json();
  } catch {
    throw new ApiError(res.status, "BAD_JSON", `the server sent a body that is not JSON (${res.status})`);
  }
  if (!res.ok || json.ok === false)
    throw new ApiError(res.status, json.code ?? "HTTP_ERROR", json.error ?? `request failed (${res.status})`, json);
  return json;
}

/** Placeholder tiles a grid shows until its first page of data lands, and their removal. */
export const skeletonTiles = (n = 12) => '<div class="ss-skel ss-skel-tile" data-skeleton></div>'.repeat(n);
export const dropSkeleton = (el) => {
  for (const s of el.querySelectorAll("[data-skeleton]")) s.remove();
};

/** Resolves once the chat is up (its live stream has an outcome, or the page has no chat: the
 *  shell's SS_CHAT_SETTLED) and the browser is idle. Heavy work (three.js, model downloads) starts
 *  here, never ahead of the interface and the chat. Immediate where neither exists (tests). */
export const afterChat = () =>
  Promise.resolve(globalThis.SS_CHAT_SETTLED).then(
    () => new Promise((ok) => (globalThis.requestIdleCallback ? globalThis.requestIdleCallback(() => ok(), { timeout: 500 }) : ok())),
  );

// The shell's bootstrap-code exchange (studio_open): page fetches wait until it has the token.
export const ready = () => Promise.resolve(globalThis.SS_READY);

/** Wait for the exchange; a failed one (no session, link used or expired) is the error, not BAD_TOKEN. */
export async function session() {
  const boot = await ready();
  if (boot && boot.ok === false) throw new ApiError(401, boot.code ?? "NO_SESSION", boot.error ?? "no studio session");
}

// `keyed: true` sends the page key: the artist's own click on a destructive route (cancel, export),
// which the link token alone cannot run. A write (any method but GET) carries the tab's edit target;
// refused with EDIT_TARGET_REQUIRED (or for a target that no longer exists) it asks once and retries.
export async function apiFetch(path, { keyed, ...opts } = {}, deps = {}) {
  await session();
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const pageKey = keyed ? globalThis.SS_PAGE?.pageKey : undefined;
  const hook = deps.editTarget ?? editHook;
  const write = (opts.method ?? "GET") !== "GET";
  const send = async (editTarget) => {
    const init = requestInit({ ...opts, pageKey, editTarget, token: deps.token ?? sessionToken() });
    const generation = globalThis.SS_PAGE?.generation;
    if (generation != null) init.headers["X-PD-Generation"] = String(generation);
    if (opts.ticket) init.headers["X-Project-Ticket"] = opts.ticket;
    if (opts.signal) init.signal = opts.signal;
    if (opts.keepalive) init.keepalive = true;
    const res = await fetchFn(`/api/art-studio/${path}`, init);
    const type = res.headers?.get?.("content-type")?.split(";")[0].trim().toLowerCase();
    if (res.ok && type === "model/gltf-binary") return res.arrayBuffer();
    return readJsonResponse(res);
  };
  const sent = write ? (hook?.current?.() ?? undefined) : undefined;
  try {
    return await send(sent);
  } catch (e) {
    const stale = sent !== undefined && e.code === "WORKDIR_UNKNOWN";
    if (!write || !hook?.ensure || !(e.code === "EDIT_TARGET_REQUIRED" || stale)) throw e;
    if (sent !== undefined) hook.invalid?.(sent);
    return send(await hook.ensure(path));
  }
}

// Media needs the token header and an <img src> cannot send one, so every image is fetched with it
// and shown through an object URL. One fetch per URL; a failed fetch is forgotten and retried.
const pending = new Map();
const resolved = new Map();

export function mediaBlobUrl(url, deps = {}) {
  if (!pending.has(url)) {
    const fetchFn = deps.fetch ?? globalThis.fetch;
    const p = session()
      .then(() => fetchFn(url, requestInit({ token: deps.token ?? sessionToken() })))
      .then(async (res) => {
        if (!res.ok) throw new ApiError(res.status, "MEDIA", `an image failed to load (${res.status})`);
        const objectUrl = URL.createObjectURL(await res.blob());
        resolved.set(url, objectUrl);
        return objectUrl;
      })
      .catch((e) => {
        pending.delete(url);
        throw e;
      });
    pending.set(url, p);
  }
  return pending.get(url);
}

export const resolvedBlobUrl = (url) => resolved.get(url) ?? null;

// Images load as they come near the viewport (one shared IntersectionObserver), so a long grid never
// queues every image ahead of the chat's and the page's own requests. With no IntersectionObserver
// (tests, old engines) or `deps.eager`, they load at once, as before. An img's data-fallback (a
// grid thumbnail's full image) loads when its data-src fails, so a missing thumbnail is never a
// broken tile.
const show = (img, src, deps, fallback) =>
  mediaBlobUrl(src, deps)
    .catch((e) => (fallback ? mediaBlobUrl(fallback, deps) : Promise.reject(e)))
    .then(
    (u) => {
      img.src = u;
    },
    () => {
      img.alt = "image failed to load";
    },
  );
let watch = null; // { IO, observer, owed: WeakMap(img -> [src, deps, fallback]) }
function watcher() {
  const IO = globalThis.IntersectionObserver;
  if (watch?.IO === IO) return watch;
  const owed = new WeakMap();
  const observer = new IO(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting || !owed.has(e.target)) continue;
        observer.unobserve(e.target);
        const [src, deps, fallback] = owed.get(e.target);
        owed.delete(e.target);
        show(e.target, src, deps, fallback);
      }
    },
    { rootMargin: "600px" },
  );
  watch = { IO, observer, owed };
  return watch;
}

/** Swap every `img[data-src]` in `scope` for its object URL — synchronously when already loaded,
 *  else once it nears the viewport. */
export function hydrateImages(scope, deps = {}) {
  const lazy = !deps.eager && typeof globalThis.IntersectionObserver === "function";
  for (const img of scope.querySelectorAll("img[data-src]")) {
    const src = img.getAttribute("data-src");
    const fallback = img.getAttribute("data-fallback");
    img.removeAttribute("data-src");
    img.removeAttribute("data-fallback");
    const ready = resolvedBlobUrl(src);
    if (ready) img.src = ready;
    else if (!lazy) show(img, src, deps, fallback);
    else {
      const w = watcher();
      w.owed.set(img, [src, deps, fallback]);
      w.observer.observe(img);
    }
  }
}
