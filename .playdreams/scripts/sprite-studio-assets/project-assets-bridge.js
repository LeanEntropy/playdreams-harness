// The project-assets sandbox and its bridge (project-assets.js mounts it). The project's module is
// project code an AGENT can write, so it never runs in the studio's origin: it runs in an
// <iframe sandbox="allow-scripts"> (opaque origin: no session token, no parent DOM, no storage)
// and reaches the studio only through this postMessage bridge, which answers a fixed allowlist of
// read-only GETs (Gallery and Images lists, their detail, their media) with the parent's token and
// refuses everything else: approvals, budgets, settings, chat, generation, any write.
// No imports and no DOM at import time, so the policy is testable on its own.

export const PD = "pd-project-assets";
export const FRAME_SANDBOX = "allow-scripts";
export const REFUSED = "not allowed through the project-assets bridge";
const MAX_HEIGHT = 4000;

const ART_ID = "[A-Za-z0-9-]{1,100}";
const IMAGE_ID = "i-\\d{3,6}";
const QUERY = "(\\?[A-Za-z0-9=&%._~+-]{0,500})?";
const PATH_ID = "p-[0-9a-f]{24}";
const SHA = "[0-9a-f]{64}";
const API_RE = new RegExp(
  `^(gallery(/facets|/targets|/item/${ART_ID}|/asset/${PATH_ID})?|images(/${IMAGE_ID}(/lineage)?)?)${QUERY}$`,
);
const VERSION_MEDIA = `version/${PATH_ID}/${SHA}|preview/${PATH_ID}/${SHA}\\?s=\\d{1,4}&r=${SHA}`;
const MEDIA_RE = new RegExp(
  `^(/api/art-studio/gallery/(file/${ART_ID}|ref/${SHA}|${VERSION_MEDIA})|/media/art-studio/image/${IMAGE_ID}\\.png)$`,
);

/** A path (relative to /api/art-studio/) the bridge will GET, or false. */
export const allowedApiPath = (p) => typeof p === "string" && API_RE.test(p);
/** A media URL the bridge will fetch as a Blob, or false. */
export const allowedMediaUrl = (u) => typeof u === "string" && MEDIA_RE.test(u);

/** The plain, cloneable answer the bridge posts for an api GET: status, type and the body text. */
export function apiReply(r) {
  const status = Number.isInteger(r?.status) && r.status >= 200 && r.status <= 599 ? r.status : 502;
  return {
    status,
    statusText: typeof r?.statusText === "string" ? r.statusText : "",
    contentType: typeof r?.contentType === "string" && r.contentType ? r.contentType : "application/json",
    body: typeof r?.body === "string" ? r.body : "",
  };
}

/** In the frame: the bridge's answer as a real Response (r.ok, r.status, r.json(), r.text(), r.blob()).
 *  Self-contained: frameDoc() embeds its source. */
export function responseFrom(d) {
  const nullBody = [204, 205, 304].includes(d.status);
  return new Response(nullBody ? null : d.body, {
    status: d.status,
    statusText: d.statusText,
    headers: { "content-type": d.contentType },
  });
}

/**
 * The parent's message handler for ONE frame. Ignores every message whose source is not that
 * frame's window or that is not a bridge message. The frame gets the module source once (after
 * it says ready), then answers to its allowlisted requests; it never gets the token, and nothing
 * it sends (headers, methods, bodies) reaches a fetch: only the validated path or URL does.
 * `apiFetch(path)` resolves to `{ status, statusText, contentType, body }` (body as text) for any
 * HTTP status; the frame turns it into a Response. A refused route rejects, like a blocked fetch.
 */
export function createBridge({ frame, source, apiFetch, fetchMedia, onResize }) {
  let inited = false;
  return async function onMessage(e) {
    const win = frame?.contentWindow;
    if (!win || e?.source !== win) return false;
    const m = e.data;
    if (!m || typeof m !== "object" || m.pd !== PD) return false;
    if (m.op === "ready") {
      if (!inited) win.postMessage({ pd: PD, op: "init", source }, "*");
      inited = true;
      return true;
    }
    if (m.op === "resize") {
      const h = Number(m.arg);
      if (Number.isFinite(h)) onResize?.(Math.max(0, Math.min(MAX_HEIGHT, Math.ceil(h))));
      return true;
    }
    if (!Number.isInteger(m.id)) return false;
    const reply = (body) => win.postMessage({ pd: PD, id: m.id, ...body }, "*");
    try {
      if (m.op === "api" && allowedApiPath(m.arg))
        reply({ ok: true, data: apiReply(await apiFetch(m.arg)) });
      else if (m.op === "media" && allowedMediaUrl(m.arg)) reply({ ok: true, data: await fetchMedia(m.arg) });
      else reply({ ok: false, error: REFUSED });
    } catch (err) {
      reply({ ok: false, error: String(err?.message ?? "request failed") });
    }
    return true;
  };
}

/**
 * The frame document. STATIC: it carries no token, no module source and nothing of the page's;
 * the source arrives by message and is imported from an object URL inside the frame's own origin.
 * In the frame, `studio` mirrors the old helpers over the bridge: apiFetch is GET-only and resolves
 * to a real Response, whatever method or body the module passes.
 */
export function frameDoc() {
  return `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;background:transparent;font:14px system-ui,sans-serif;color:#888}</style>
</head><body><div id="section"></div><script type="module">
const PD = ${JSON.stringify(PD)};
const pending = new Map();
let seq = 0;
let started = false;
const call = (op, arg) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  parent.postMessage({ pd: PD, id, op, arg }, "*");
});
const responseFrom = ${String(responseFrom)};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const studio = Object.freeze({
  apiFetch: (path) => call("api", path).then(responseFrom),
  mediaBlobUrl: async (url) => URL.createObjectURL(await call("media", url)),
  hydrateImages: (scope) => {
    for (const img of scope.querySelectorAll("img[data-src]")) {
      const src = img.getAttribute("data-src");
      img.removeAttribute("data-src");
      studio.mediaBlobUrl(src).then((u) => { img.src = u; }, () => { img.alt = "image failed to load"; });
    }
  },
  esc,
});
const section = document.getElementById("section");
const fail = (msg) => { section.textContent = "Project assets: " + msg; };
addEventListener("message", async (e) => {
  if (e.source !== parent) return;
  const m = e.data;
  if (!m || m.pd !== PD) return;
  if (m.op === "init" && !started) {
    started = true;
    const url = URL.createObjectURL(new Blob([String(m.source)], { type: "text/javascript" }));
    try {
      const mod = await import(url);
      if (typeof mod.mount !== "function") return fail("the module exports no mount(section, studio)");
      await mod.mount(section, studio);
    } catch (err) {
      fail(err?.message ?? "the module failed");
    } finally {
      URL.revokeObjectURL(url);
    }
    return;
  }
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.ok) p.res(m.data);
  else p.rej(new Error(m.error ?? "refused"));
});
new ResizeObserver(() => parent.postMessage({ pd: PD, op: "resize", arg: document.documentElement.scrollHeight }, "*")).observe(document.body);
parent.postMessage({ pd: PD, op: "ready" }, "*");
</script></body></html>`;
}
