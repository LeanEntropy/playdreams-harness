// A static server for a finished build, mounted at a subfolder the way a real host would do it. It
// answers 404 for everything else, so a wrong absolute path in a game shows up instead of working by
// luck. For tests and `web-release.mjs smoke` only: it listens on this machine alone.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, relative, resolve } from "node:path";
import { escapesDir } from "./win-cmd.mjs";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".glb": "model/gltf-binary",
};

function fileFor(mounts, path) {
  const base = Object.keys(mounts).find((b) => path.startsWith(b));
  if (!base) return null;
  const dir = resolve(mounts[base]);
  const file = join(dir, path.slice(base.length) || "index.html");
  if (escapesDir(relative(dir, file))) return null;
  try {
    return statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** Serve `dir` at `base`, or several folders through `mounts`. → { url, requests, close } */
export async function serveFolder({ dir, base = "/", mounts = { [base]: dir } }) {
  const requests = [];
  const server = createServer((req, res) => {
    let path = null;
    try {
      path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    } catch {
      /* a malformed address is not found */
    }
    requests.push(path);
    // Browsers ask for this on their own; it says nothing about the build.
    if (path === "/favicon.ico") return res.writeHead(204).end();
    const file = path && fileFor(mounts, path);
    if (!file) return res.writeHead(404).end("not found");
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    createReadStream(file).pipe(res);
  });
  await new Promise((ok, no) => server.once("error", no).listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${server.address().port}${Object.keys(mounts)[0]}`,
    requests,
    close: () =>
      new Promise((ok) => {
        server.close(ok);
        server.closeAllConnections();
      }),
  };
}
