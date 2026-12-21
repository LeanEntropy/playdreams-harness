// The studio's routes, one URL prefix, one asset allowlist, one token, one router exclusion.
//
// THIS FILE OWNS THE ONE INTENDED TOKEN-GATE EXEMPTION IN THE SYSTEM, and sprite-studio-auth.mjs's
// header names its terms: the shell's bootstrap GET is a top-level navigation carrying the token
// in a fragment (which browsers never send), so it cannot present a token header. Everything the
// page then calls is gated. The exemption is therefore written as narrowly as it can be:
//
//   - it drops the TOKEN and nothing else. Host stays exact (the DNS-rebinding defence) and the
//     method stays read-only, so no write verb reaches a shell or an asset;
//   - the claimed surface is the SHELL_PATHS literals plus one frozen allowlist of leaf names
//     (sprite-studio-shell-assets.mjs). The URL is a LOOKUP KEY, never a path fragment: every
//     servable file's absolute path is computed at module load from a name that module spells
//     itself, so there is nothing for traversal or an
//     encoded separator to act on, and a name outside the allowlist is refused before any
//     filesystem call;
//   - routing is off the RAW request target. Parsing it as a URL and reading the path component
//     silently resolves a percent-encoded dot-dot escape, which is how two earlier tasks in this
//     plan shipped a traversal. Nothing here parses or decodes;
//   - the repo root must be ABSOLUTE. safeMessage's guarantee that no rejection carries a
//     filesystem path is weaker with a relative root, so a relative one is a configuration error
//     and is refused before a byte is served. This handler's own refusals go further and are
//     fixed static strings, which is the same guarantee reached more cheaply.
//
// The shells hold no secret and read no user data (first paint: sprite-studio-shell-first-paint).
// companion.css is SERVED from its canonical location, so the studio cannot drift from it.
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { humanLabel } from "./lib/human-identity.mjs";
import { pluginScriptTags } from "./lib/studio-plugins.mjs";
import "./project-tabs.mjs"; // registers the plugin tabs' asset maps before any page renders
import { projectPageScript } from "./project-tabs-http.mjs";
import { expectedOrigins, SECURITY_HEADERS } from "./sprite-studio-auth.mjs";
import {
  assetFile,
  extraAsset,
  importMap,
  SHELL_ASSETS,
  STYLES,
} from "./sprite-studio-shell-assets.mjs";
import * as firstPaint from "./sprite-studio-shell-first-paint.mjs";
import { embed, videoDataScript } from "./sprite-studio-shell-video.mjs";
import { renderGear, renderKeysLink, renderTopNav } from "./studio-nav.mjs";
import { readWanProviderSetting } from "./video-settings.mjs";

// Only routes whose page script exists on disk are declared here (an earlier foundation shell
// shipped a 200 page whose <script> 404'd). A shell test asserts every declared route's script
// exists on disk. Key order is the header nav's order (studio-nav.mjs; a layout test pins it).
export const SHELL_PATHS = Object.freeze({
  images: "/art-studio/images",
  models: "/art-studio/3d",
  studio: "/art-studio",
  characters: "/art-studio/characters",
  gallery: "/art-studio/gallery",
  settings: "/art-studio/settings",
  keys: "/art-studio/keys",
});
export const ASSET_PREFIX = `${SHELL_PATHS.studio}/assets/`;
/** Frozen, null-prototype: leaf name -> [directory, content type] (sprite-studio-shell-assets). */
export { SHELL_ASSETS };

const HTML = "text/html; charset=utf-8";
const TEXT = "text/plain; charset=utf-8";
const NOT_FOUND = "not found";
const READ_METHODS = new Set(["GET", "HEAD"]);

const META = Object.assign(Object.create(null), {
  characters: {
    title: "3D Character Studio",
    nav: "characters",
    crumb: null,
    script: "characters/main.js",
    // mount: the page boots `mount({ root, apiFetch, fetchModel })` (project-tabs-http.mjs).
    mount: true,
    permissionsPolicy: "camera=(self)",
  },
  studio: { title: "Sprites", nav: "sprite", crumb: "Subjects", script: "studio.js" },
  gallery: { title: "Gallery", nav: "gallery", crumb: null, script: "gallery.js" },
  images: { title: "Images", nav: "images", crumb: null, script: "images.js" },
  models: { title: "3D", nav: "models", crumb: null, script: "gallery.js" },
  settings: { title: "Settings", nav: "settings", crumb: null, script: "settings.js" },
  keys: { title: "Keys", nav: "keys", crumb: null, script: "keys.js" },
});
const asset = (name) => `${ASSET_PREFIX}${name}`;

// One header line on every route: brand, the nav (studio-nav.mjs; always inline, it scrolls
// sideways at narrow widths rather than folding into a menu), the page's own leaf as a slim crumb,
// then the theme toggle, the Settings gear and the viewer. No left sidebar. Nav links with a tab are the
// studio_navigate buttons (studio-ui.js).
// The viewer: the human's GitHub login (the host reads it once from the PD key file identity,
// never the key), else "You". HTML-escaped, whatever the login holds.
const escHtml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
export function viewerBadge(login) {
  const label = humanLabel(login);
  const initial = escHtml(label.slice(0, 1).toUpperCase());
  return `<div class="ss-who" title="${escHtml(label)}"><span class="nav-av">${initial}</span><span class="t">${escHtml(label)}</span></div>`;
}

function topbar(route, login, theme) {
  const on = (t) => (t === theme ? " on" : "");
  const m = META[route];
  const crumb =
    m.crumb === null
      ? ""
      : `<div class="crumbs"><span class="sep">/</span><b id="crumb-leaf">${m.crumb}</b></div>`;
  return `<header class="topbar">
  <div class="brand"><span class="brand-mark">PD</span><span class="brand-text"><span class="brand-name">PlayDreams</span><span class="brand-sub">Art Studio</span></span></div>
  ${renderTopNav(m.nav)}
  ${crumb}
  <div class="topbar-spacer"></div>
  <div class="theme-toggle">
    <button class="tt-opt tt-light${on("light")}" type="button" data-theme="light" data-local="theme" aria-label="light">&#9788;</button>
    <button class="tt-opt tt-dark${on("dark")}" type="button" data-theme="dark" data-local="theme" aria-label="dark">&#9789;</button>
  </div>
  ${renderKeysLink(m.nav)}
  ${renderGear(m.nav)}
  ${viewerBadge(login)}
</header>`;
}

/** The viewer's remembered theme from the request's ss_theme cookie (theme.js writes it): light
 *  unless it says dark. Cookies are not keyed by port, so the choice outlives a studio relaunch. */
export function themeOf(cookieHeader) {
  return /(?:^|;\s*)ss_theme=dark(?:;|$)/.test(String(cookieHeader ?? "")) ? "dark" : "light";
}

/** @param {{route: keyof SHELL_PATHS}} arg */
export function renderShell({ route, login = null, video, theme = "light" } = {}) {
  const dark = theme === "dark";
  if (typeof route !== "string" || !Object.hasOwn(META, route))
    throw new Error(`sprite-studio: unknown shell route`);
  const m = META[route];
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${m.title} &middot; Art Studio</title>
${STYLES.map((s) => `<link rel="stylesheet" href="${asset(s)}">`).join("\n")}
${importMapScript()}
</head><body class="sprite-studio"${dark ? "" : ' data-theme="light"'}>
<div class="app">
${topbar(route, login, dark ? "dark" : "light")}
<div class="main">
<div class="content" id="ss-root">${firstPaint.pageSkeleton(route)}</div>
</div>
${firstPaint.chatPlaceholder(route === "studio" ? "sprites" : route)}
</div>
${firstPaint.modulePreloads(["theme.js", "studio-chat.js", m.script], asset)}
<script type="module">
  // The token arrives in the fragment (never sent to a server), is moved into sessionStorage and
  // is stripped from the address bar so it cannot be copied out of a screenshot.
  const m = /(?:^|[#&])t=([0-9a-f]{64})/.exec(location.hash);
  // Keep the query — the picker routes on ?take=… — and drop only the token fragment.
  if (m) { sessionStorage.setItem("ssToken", m[1]); history.replaceState(null, "", location.pathname + location.search); }
  window.SS_TOKEN_HEADER = "X-Sprite-Studio-Token";
  // studio_open's single-use bootstrap code arrives as ?code=. It is stripped from the address bar
  // at once and traded for { linkToken, pageKey } over POST /api/bootstrap. The page key lives in
  // this tab's sessionStorage beside the token (same origin, this tab only, gone when it closes), so
  // the nav's full-page moves to Keys or Settings keep it; no tool, host file or URL holds it. Page
  // fetches wait on SS_READY. A reused code reads "this link was already used". The generation is
  // the host's hex nonce: kept as the string it is (a Number() of it is NaN and the chat never starts).
  const q = new URLSearchParams(location.search);
  const code = q.get("code");
  if (code !== null) { q.delete("code"); const s = q.toString(); history.replaceState(null, "", location.pathname + (s ? "?" + s : "")); }
  const kept = sessionStorage.getItem("ssPageKey");
  if (!code && kept) window.SS_PAGE = Object.freeze({ pageKey: kept, generation: sessionStorage.getItem("ssGen") });
  // A tab opened without a code (a bookmark, a restored tab, a copied address) and with no
  // token from an earlier exchange has no session: say so, instead of letting every fetch go out
  // tokenless and come back BAD_TOKEN.
  const NO_SESSION = { ok: false, code: "NO_SESSION", error: "this tab has no studio session: ask Jen to open the studio again (studio_open)" };
  window.SS_READY = !code ? (async () => (sessionStorage.getItem("ssToken") ? { ok: true } : NO_SESSION))() : fetch("/api/bootstrap", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }), cache: "no-store" })
    .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) return { ok: false, code: j.code ?? "ERROR", error: j.error ?? "the studio refused this link" };
      sessionStorage.setItem("ssToken", j.linkToken); sessionStorage.setItem("ssGen", String(j.generation)); sessionStorage.setItem("ssPageKey", j.pageKey);
      // The session that opened this tab: its chat goes there (studio-chat-target.js). Routing only.
      if (j.openerLinkId) sessionStorage.setItem("ssOpener", j.openerLinkId); else sessionStorage.removeItem("ssOpener");
      window.SS_PAGE = Object.freeze({ pageKey: j.pageKey, generation: j.generation }); return { ok: true }; })
    .catch(() => ({ ok: false, code: "UNREACHABLE", error: "the studio did not answer" }));
</script>
${videoDataScript(route, video)}
<script type="module" src="${asset("theme.js")}"></script>
<script type="module" src="${asset("studio-chat.js")}"></script>
${projectPageScript(m, asset)}${pluginScriptTags(ASSET_PREFIX)}
</body></html>`;
}

// The page's one import map (extra asset maps' specifiers, e.g. "three"); none when unregistered.
function importMapScript() {
  const m = importMap(ASSET_PREFIX);
  return m ? `<script type="importmap">${embed(m)}</script>` : "";
}

function send(res, status, contentType, body, headers) {
  res.writeHead(status, { "Content-Type": contentType, ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function routeOf(rawPath) {
  for (const [route, p] of Object.entries(SHELL_PATHS)) if (rawPath === p) return route;
  return null;
}

// BAD_CONFIG: an absent or relative repoRoot, a relative `root` (optional, never relative), or an
// unusable port (checkRequest calls that BAD_CONFIG too, so both answer the same, never a 403).
function usablePort(port) {
  const n = typeof port === "string" && port.trim() !== "" ? Number(port) : port;
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

const badConfig = (ctx) =>
  !(typeof ctx.repoRoot === "string" && isAbsolute(ctx.repoRoot)) ||
  (ctx.root !== undefined && !(typeof ctx.root === "string" && isAbsolute(ctx.root))) ||
  usablePort(ctx.port) === null;

/**
 * Serve the shells and the allowlisted assets. Unauthenticated by design, narrow by
 * construction. Returns true when this handler owned the request (served or refused it), false
 * when it did not claim it at all — a near-miss is somebody else's 404, never this handler's.
 */
export async function handleShell(req, res, ctx = {}) {
  const raw = String(req?.url ?? "")
    .split("?")[0]
    .split("#")[0];
  const route = routeOf(raw);
  const isAsset = raw.startsWith(ASSET_PREFIX);
  if (route === null && !isAsset) return false;

  if (badConfig(ctx ?? {})) {
    send(res, 500, TEXT, "BAD_CONFIG");
    return true;
  }
  const hosts = expectedOrigins(usablePort(ctx.port)).map((o) => o.slice("http://".length));
  const host = typeof req?.headers?.host === "string" ? req.headers.host : null;
  if (host === null || !hosts.includes(host)) {
    send(res, 403, TEXT, "forbidden");
    return true;
  }
  const method = typeof req?.method === "string" ? req.method.toUpperCase() : "";
  if (!READ_METHODS.has(method)) {
    send(res, 405, TEXT, "method not allowed");
    return true;
  }
  if (route !== null) {
    const video = {
      secretsPresent: ctx.cfg?.secretsPresent,
      setting: ctx.repoRoot ? readWanProviderSetting(ctx.repoRoot) : null,
    };
    const theme = themeOf(req?.headers?.cookie);
    const policy = META[route].permissionsPolicy;
    send(
      res,
      200,
      HTML,
      renderShell({ route, login: ctx.login ?? null, video, theme }),
      policy ? { "Permissions-Policy": policy } : undefined,
    );
    return true;
  }
  const name = raw.slice(ASSET_PREFIX.length);
  const file = assetFile(name);
  if (file === undefined) {
    // A registered extra asset map (the viewer runtime, …): exact suffixes only, gated.
    const extra = await extraAsset(name, ctx).catch(() => null);
    const bytes = extra ? await readFile(extra.abs).catch(() => null) : null;
    if (bytes === null) send(res, 404, TEXT, NOT_FOUND);
    else send(res, 200, extra.type, bytes);
    return true;
  }
  const body = await readFile(file).catch(() => null);
  if (body === null) {
    send(res, 404, TEXT, NOT_FOUND);
    return true;
  }
  send(res, 200, SHELL_ASSETS[name][1], body);
  return true;
}
