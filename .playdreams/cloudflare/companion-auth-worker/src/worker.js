// .playdreams/cloudflare/companion-auth-worker/src/worker.js
import { isAuthorized, subdomainOf } from "./auth.mjs";
import { contentTypeFor } from "./mime.mjs";

const REALM = "Companion";
// Mirrors paths.mjs's COMPANION_DIR. The Worker runtime has no Node `fs`, so it
// can't import paths.mjs directly (that module reads the filesystem to detect
// the legacy layout) -- kept in sync by hand; covered by the redirect test.
const COMPANION_DIR = ".playdreams/var/companion";

// GET/HEAD (anything that isn't a POST /api/* write) is served straight from
// the R2 snapshot -- no origin fetch, no tunnel, works with the PC off.
async function serveFromR2(req, env, sub, url) {
  if (!sub) return new Response("not found", { status: 404 });
  if (url.pathname === "/") {
    // Mirrors companion-serve.mjs's own GET / -> 302 redirect: the browser's
    // address bar must land on the file's TRUE nested URL so the page's
    // ../../../-relative asset refs and same-directory assets/companion.css
    // ref both resolve against the right base.
    return new Response(null, { status: 302, headers: { Location: `/${COMPANION_DIR}/index.html` } });
  }
  // URL-decode before building the key -- matches companion-serve.mjs's own
  // safePath (decodeURIComponent), which is what companion-publish.mjs's
  // r2KeyFor mirrors when it stores raw filesystem bytes under a key like
  // "maj/art/hero pose.png". Without this, a browser request for the
  // percent-encoded "/art/hero%20pose.png" builds the key
  // "maj/art/hero%20pose.png" -- which was never the key the object was
  // stored under -- and 404s even though the identical asset serves fine
  // locally. A malformed escape sequence falls back to the raw pathname
  // rather than throwing (matches safePath's try/catch posture).
  let decodedPath;
  try { decodedPath = decodeURIComponent(url.pathname); }
  catch { decodedPath = url.pathname; }
  const key = `${sub}/${decodedPath.replace(/^\/+/, "")}`;
  const obj = await env.COMPANION_SITES.get(key);
  if (!obj) return new Response("not found", { status: 404 });
  const headers = new Headers({
    "Content-Type": contentTypeFor(key),
    // Same cross-origin isolation companion-serve.mjs sends -- a Godot web
    // export's SharedArrayBuffer needs this to instantiate inside a `play`
    // block iframe served from the hosted snapshot.
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
  });
  return new Response(req.method === "HEAD" ? null : obj.body, { status: 200, headers });
}

export default {
  async fetch(req, env) {
    const user = env.COMPANION_CLOUDFLARE_USER ?? "director";
    const pass = env.COMPANION_CLOUDFLARE_PASSWORD ?? "";
    if (!pass || !isAuthorized(req.headers.get("Authorization"), user, pass)) {
      return new Response("Login required.", {
        status: 401,
        headers: { "WWW-Authenticate": `Basic realm="${REALM}"` },
      });
    }
    const base = env.COMPANION_CLOUDFLARE_BASE_DOMAIN; // no default: set it in wrangler.toml [vars]
    const url = new URL(req.url);
    const sub = subdomainOf(url.hostname, base);

    if (req.method === "POST" && url.pathname.startsWith("/api/")) {
      const headers = new Headers(req.headers);      // mutable copy
      // Always set or strip -- a client must NEVER be able to supply this
      // header (the router trusts it as authoritative).
      if (sub) headers.set("X-Companion-Subdomain", sub);
      else headers.delete("X-Companion-Subdomain");
      return fetch(new Request(req, { headers }));    // -> origin = tunnel -> router
    }

    return serveFromR2(req, env, sub, url);
  },
};
