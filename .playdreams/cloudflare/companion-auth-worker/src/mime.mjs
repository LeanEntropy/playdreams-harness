// .playdreams/cloudflare/companion-auth-worker/src/mime.mjs
// Mirrors companion-serve.mjs's MIME table. Duplicated (not imported) on
// purpose -- the Worker bundle has no Node `fs`/`path`, so it can't share a
// module with .playdreams/scripts/ without pulling Node built-ins into the
// Workers runtime bundle. Keep both tables in sync by hand.
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ico": "image/x-icon",
  ".wasm": "application/wasm", ".pck": "application/octet-stream",
};

export function contentTypeFor(key) {
  const i = String(key).lastIndexOf(".");
  const ext = i >= 0 ? String(key).slice(i).toLowerCase() : "";
  return MIME[ext] ?? "application/octet-stream";
}
