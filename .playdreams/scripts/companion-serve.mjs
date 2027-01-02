// The Companion local server: serves the static site AND closes the bi-directional
// loop. It binds 127.0.0.1 ONLY (a dev tool, never exposed) and serves files from
// the PROJECT ROOT so page asset refs like `art/hero.png` resolve. Its single
// write endpoint, POST /api/reply, appends the human's response to replies.events
// (the inbox the AI reads next turn) -- it can write nothing else. Zero deps.
// Every write (reply + manage) passes lib/companion-write-guard.mjs first: loopback Host, same
// Origin, and the per-server-start token injected into the HTML pages this server serves.
// Reads need a loopback or this project's own public Host, and never reach a secret file
// (servablePath in companion-private-path.mjs).
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { archive, deleteEntry, unarchive } from "./companion-archive.mjs";
import { ensureDnsRoute } from "./companion-dns.mjs";
import { hasRootDesignator, servablePath } from "./companion-private-path.mjs";
import {
  cloudflareEnabled,
  deregister,
  publicHosts,
  publicUrl,
  register,
  registryPath,
  slugifySubdomain,
} from "./companion-registry.mjs";
import { appendReply, COMPANION_DIR, REPLIES_PATH } from "./decision-companion.mjs";
import { startBackgroundPublish } from "./lib/companion-publish-async.mjs";
import { studioLinkLine } from "./lib/companion-studio-link.mjs";
import {
  hostRefusal,
  injectToken,
  newSessionToken,
  writeRefusal,
} from "./lib/companion-write-guard.mjs";
import { spawn } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { STATE_DIR } from "./paths.mjs";
import { buildSite } from "./render-companion-site.mjs";
import { handlePrivateRequest, spriteStudioContext } from "./sprite-studio-mount.mjs";
import { recordApproval } from "./taste-memory.mjs";

// Sprite Studio's mount lives in its own module: this file stays the Companion's server, and the
// wiring — which is where the whole token-gate story becomes true or stays theoretical — is
// readable in one place with its obligations written next to it.
export { spriteStudioContext } from "./sprite-studio-mount.mjs";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  // Godot web exports (the `play` block embeds them):
  ".wasm": "application/wasm",
  ".pck": "application/octet-stream",
};

export function contentType(p) {
  return MIME[extname(p).toLowerCase()] ?? "application/octet-stream";
}

// Resolve a URL path under `root`, REFUSING anything that escapes it (no `..`
// traversal, no absolute reads). Returns an absolute path or null.
export function safePath(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(urlPath).split("?")[0].split("#")[0]);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, "");
  // A request target names a path RELATIVE to the root. If it carries a root designator of
  // its own — a Windows drive, a UNC share, a `\\?\` device path — `resolve` below re-anchors
  // on the CALLER's designator and the containment check then measures against a path the
  // caller chose. `C:foo` is the dangerous form: drive-RELATIVE, so `isAbsolute` is false, it
  // resolves against that drive's current directory, and when the root is on the same drive
  // it lands back inside the root — containment passes and any file under it is served, the
  // Sprite Studio store included.
  //
  // SHARED with companion-router's boundary, not reimplemented: when the two sides each had
  // their own idea of a designator, the `\\?\` form was refused here and waved through there.
  if (hasRootDesignator(rel)) return null;
  const abs = resolve(root, rel);
  const rootAbs = resolve(root);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) return null;
  return abs;
}

// Parse + persist one reply. Never trusts the body shape.
//
// This is also the harness's ONE art-approval event: a human clicking approve in the
// Companion. Taste memory hangs off it (`taste` forwards the store's paths/ledger for
// tests) so an approved image is remembered where it can be replayed — see
// taste-memory.recordApproval, which ignores every reply that is not an image approval.
export async function handleReply(rawBody, repliesPath = REPLIES_PATH, taste = {}) {
  let data;
  try {
    data = JSON.parse(rawBody || "{}");
  } catch {
    throw new Error("bad json");
  }
  const stored = appendReply(
    {
      scope: data.scope,
      ref: data.ref,
      verdict: data.verdict,
      comment: data.comment,
      anchor: data.anchor,
      // Amendment fields (Phase 2b) — an edit/withdraw/note is a plain reply, no new
      // endpoint. Whitelisted like `anchor`; appendReply stores each only when set
      // and stamps a fresh id, so junk fields never persist.
      amends: data.amends,
      withdrawn: data.withdrawn,
      origin: data.origin,
    },
    repliesPath,
  );
  // Never let a taste-memory failure cost the human their reply — the reply is the record
  // of truth; the exemplar is a convenience derived from it.
  try {
    recordApproval(stored, taste);
  } catch (e) {
    console.error(`[companion] taste memory skipped: ${e.message}`);
  }
  return stored;
}

// The entry-management write endpoints: archive / unarchive / delete. Unlike the
// reply endpoint these MUTATE companion sources, so they're tightly bounded —
// local-only (the server binds 127.0.0.1), id is required, and `delete` only
// succeeds on an already-archived entry (the two-step safety gate is enforced in
// companion-archive.deleteEntry). Each action rebuilds the static site so the
// client just reloads. Never trusts the body shape.
const MANAGE_ACTIONS = new Set(["archive", "unarchive", "delete"]);

export async function handleManage(rawBody, action, companionDir = COMPANION_DIR) {
  if (!MANAGE_ACTIONS.has(action)) throw new Error(`unknown action: ${action}`);
  let data;
  try {
    data = JSON.parse(rawBody || "{}");
  } catch {
    throw new Error("bad json");
  }
  const id = String(data.id ?? "").trim();
  const kind = String(data.kind ?? "").trim();
  if (!id) throw new Error("missing id");
  if (action === "archive") archive(companionDir, id);
  else if (action === "unarchive") unarchive(companionDir, id);
  else deleteEntry(companionDir, id, kind); // throws unless the entry is archived
  buildSite(companionDir);
  return { ok: true, action, id, kind };
}

// "/api/archive" -> "archive" (ignoring any query string); null for non-manage urls.
function manageAction(url) {
  const m = String(url).match(/^\/api\/(archive|unarchive|delete)(\?|$)/);
  return m ? m[1] : null;
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((res, rej) => {
    let buf = "";
    let over = false;
    req.on("data", (c) => {
      buf += c;
      if (buf.length > limit) {
        over = true;
        req.destroy();
      }
    });
    req.on("end", () => (over ? rej(new Error("too large")) : res(buf)));
    req.on("error", rej);
  });
}

export function createCompanionServer({
  root = process.cwd(),
  repliesPath,
  companionDir,
  indexUrl = `/${COMPANION_DIR}/index.html`,
  spriteStudio = null,
  token = newSessionToken(),
  hosts = [],
} = {}) {
  const replies = repliesPath ?? resolve(root, REPLIES_PATH);
  const compDir = companionDir ?? resolve(root, COMPANION_DIR);
  const server = createServer(async (req, res) => {
    try {
      // FIRST, and before the method guard below: the Sprite Studio API uses POST and PATCH, so
      // anything placed after that guard would be answered 405 before it was reached. When no
      // studio is mounted this returns false immediately and nothing about the Companion's own
      // routing changes. See sprite-studio-mount.mjs for why the ordering inside it is what it is.
      if (await handlePrivateRequest(req, res, spriteStudio)) return;
      // Every state-changing endpoint below is guarded BEFORE its body is read: another page open
      // in the browser can reach 127.0.0.1 too (lib/companion-write-guard.mjs).
      const isReply =
        req.method === "POST" && (req.url === "/api/reply" || req.url.startsWith("/api/reply?"));
      if (isReply || (req.method === "POST" && manageAction(req.url))) {
        const refusal = writeRefusal(req.headers, token);
        if (refusal) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: `forbidden: ${refusal}` }));
          return;
        }
      }
      if (hostRefusal(req.headers, hosts)) {
        res.writeHead(403);
        res.end("forbidden");
        return;
      }
      if (isReply) {
        const stored = await handleReply(await readBody(req), replies);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, stored }));
        return;
      }
      const action = req.method === "POST" ? manageAction(req.url) : null;
      if (action) {
        try {
          const result = await handleManage(await readBody(req), action, compDir);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(result));
        } catch (e) {
          // A refused delete (entry not archived) is a conflict, not a bad request.
          const code = /not archived|non-archived/i.test(e.message) ? 409 : 400;
          res.writeHead(code, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405);
        res.end("method not allowed");
        return;
      }
      if (req.url === "/" || req.url === "") {
        res.writeHead(302, { Location: indexUrl });
        res.end();
        return;
      }
      const abs = safePath(root, req.url);
      if (!abs) {
        res.writeHead(403);
        res.end("forbidden");
        return;
      }
      const file = servablePath(root, abs);
      const st = file && (await stat(file).catch(() => null));
      if (!st || st.isDirectory()) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      const type = contentType(abs);
      const raw = await readFile(file);
      // Pages carry this server start's write token; companion.js sends it back on every write.
      const body = type.startsWith("text/html") ? injectToken(raw.toString("utf8"), token) : raw;
      res.writeHead(200, {
        "Content-Type": type,
        "Cache-Control": "no-cache",
        // Cross-origin isolation: Godot 4 web exports need SharedArrayBuffer,
        // which browsers only enable under COOP+COEP. This is what lets the
        // `play` block run an exported build inside a Companion page. All
        // Companion assets are same-origin (served from the project root), so
        // nothing else is affected.
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch (err) {
      res.writeHead(err.message === "bad json" ? 400 : 500);
      res.end(String(err.message || "error"));
    }
  });
  server.companionToken = token;
  return server;
}

// Bind on 127.0.0.1, preferring `preferredPort` but falling back to an OS-chosen
// free port if it's taken (so a second project doesn't collide on 4178), then
// register {subdomain -> actual port} so the router can find us. Resolves with the
// live server + the port actually bound.
export function startWithRegistry({
  root = process.cwd(),
  preferredPort = 4178,
  subdomain,
  registryFile,
  register: doRegister = true,
  spriteStudio = null,
} = {}) {
  const sub = subdomain ?? slugifySubdomain(basename(resolve(root)));
  const hosts = doRegister ? publicHosts(sub) : [];
  const server = createCompanionServer({ root, spriteStudio, hosts });
  return new Promise((res, rej) => {
    const attempt = (p, allowFallback) => {
      server.once("error", (e) => {
        if (e.code === "EADDRINUSE" && allowFallback) attempt(0, false);
        else rej(e);
      });
      server.listen(p, "127.0.0.1", () => {
        server.removeAllListeners("error"); // drop the bind-retry handler now that we're listening
        const port = server.address().port;
        if (doRegister) register(sub, port, {}, registryFile ?? registryPath());
        res({ server, port, subdomain: sub, registered: doRegister });
      });
    };
    attempt(preferredPort, true);
  });
}

// --- liveness + detached launch ----------------------------------------------
// The Companion server gets REAPED: a `run_in_background` bash server dies with the
// session or agent that started it — observed twice within minutes from the MAIN
// session, not just from subagents. So (a) printing a URL is NOT evidence the site is
// up, and (b) there has to be a launch mode that outlives the shell.
//
// The record (and the detached server's log) lives in the project's runtime state dir,
// .playdreams/var/state/ — gitignored, never committed, and never outside the project.
// `tmp` is the dir that holds them (a seam for the tests).
export function serveStateDir(root = process.cwd()) {
  return join(resolve(root), STATE_DIR);
}

export function serveStatePath(root = process.cwd(), tmp = serveStateDir(root)) {
  const key = createHash("sha1").update(resolve(root)).digest("hex").slice(0, 12);
  return join(tmp, `playdreams-companion-${key}.json`);
}

export function serveLogPath(root = process.cwd(), tmp = serveStateDir(root)) {
  return serveStatePath(root, tmp).replace(/\.json$/, ".log");
}

export function writeServeState(state, root = process.cwd(), tmp = serveStateDir(root)) {
  const p = serveStatePath(root, tmp);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ ...state, root: resolve(root) }, null, 2));
  return p;
}

export function readServeState(root = process.cwd(), tmp = serveStateDir(root)) {
  const p = serveStatePath(root, tmp);
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function clearServeState(root = process.cwd(), tmp = serveStateDir(root)) {
  try {
    rmSync(serveStatePath(root, tmp), { force: true });
  } catch {
    /* best effort */
  }
}

// signal 0 = "does this pid exist?" (EPERM means it exists but isn't ours).
function defaultPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// Is a Companion server actually serving this project? Two independent checks — the
// pid still exists AND the port answers — because a reaped server leaves a stale
// record and a recycled pid would otherwise read as alive. Never throws.
export async function serveStatus({
  root = process.cwd(),
  tmp = serveStateDir(root),
  fetchImpl = fetch,
  pidAlive = defaultPidAlive,
  timeoutMs = 1500,
} = {}) {
  const state = readServeState(root, tmp);
  if (!state?.pid || !state?.port)
    return { alive: false, reason: "no companion server recorded for this project" };
  const url = state.url ?? `http://127.0.0.1:${state.port}/${COMPANION_DIR}/index.html`;
  if (!pidAlive(state.pid))
    return {
      alive: false,
      stale: true,
      pid: state.pid,
      port: state.port,
      url,
      reason: `pid ${state.pid} is gone — the server was reaped (started ${state.startedAt ?? "?"}); restart it`,
    };
  try {
    const res = await fetchImpl(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok)
      return {
        alive: false,
        pid: state.pid,
        port: state.port,
        url,
        reason: `server answered ${res.status} for ${url}`,
      };
  } catch (e) {
    return {
      alive: false,
      pid: state.pid,
      port: state.port,
      url,
      reason: `pid ${state.pid} is alive but 127.0.0.1:${state.port} did not answer (${e.message})`,
    };
  }
  return { alive: true, pid: state.pid, port: state.port, url, startedAt: state.startedAt };
}

// Start the server in a process DETACHED from this shell: its own process group,
// stdio to a log file, unref'd — so reaping the agent's background bash does not take
// it with it. Not a guarantee (a hard process-tree kill still wins); the honest
// fallback is the user running companion-serve in their own terminal.
export function launchDetached({
  root = process.cwd(),
  args = [],
  tmp = serveStateDir(root),
  spawnImpl = spawn,
  script = fileURLToPath(import.meta.url),
  node = process.execPath,
  openLog = true,
} = {}) {
  const logPath = serveLogPath(root, tmp);
  mkdirSync(dirname(logPath), { recursive: true });
  const out = openLog ? openSync(logPath, "a") : "ignore";
  const child = spawnImpl(node, [script, ...args], {
    cwd: resolve(root),
    harnessChild: true, // the relaunched server resolves config itself (loadEnvOrExit)
    detached: true,
    windowsHide: true,
    stdio: ["ignore", out, out],
  });
  child.unref();
  return { pid: child.pid, logPath };
}

// CLI: node companion-serve.mjs [--port N] [--root DIR] [--subdomain S] [--no-build]
//                               [--detach] [--status]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(n);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = argv.includes("--root") ? resolve(flag("--root")) : process.cwd();

  // --status: is a server actually up for this project? Prints JSON + one human line
  // and exits 1 when it is NOT — so a caller can never hand the user a URL that 404s.
  if (argv.includes("--status")) {
    const st = await serveStatus({ root });
    console.log(JSON.stringify(st));
    console.error(
      st.alive
        ? `[companion] alive — ${st.url} (pid ${st.pid})`
        : `[companion] NOT RUNNING — ${st.reason}. Start it: node .playdreams/scripts/companion-serve.mjs --detach`,
    );
    process.exit(st.alive ? 0 : 1);
  }

  // --detach: re-launch this script in its own process group so reaping the agent's
  // background shell does not kill the server, then wait for it to answer.
  if (argv.includes("--detach")) {
    const passthrough = argv.filter((a) => a !== "--detach");
    const { pid, logPath } = launchDetached({ root, args: passthrough });
    console.log(`[companion] detached server pid ${pid}; log -> ${logPath}`);
    let st = { alive: false, reason: "did not come up in time" };
    for (let i = 0; i < 24 && !st.alive; i++) {
      await new Promise((r) => setTimeout(r, 250));
      st = await serveStatus({ root });
    }
    console.log(JSON.stringify(st));
    if (st.alive) console.error(`[companion] alive — ${st.url}`);
    else console.error(`[companion] detached start FAILED — ${st.reason}; see ${logPath}`);
    process.exit(st.alive ? 0 : 1);
  }

  loadEnvOrExit(resolve(root));
  const subdomain =
    flag("--subdomain") ??
    process.env.COMPANION_CLOUDFLARE_SUBDOMAIN ??
    slugifySubdomain(basename(root));
  const preferredPort = Number(flag("--port") ?? process.env.COMPANION_PORT ?? 4178);
  const cfEnabled = cloudflareEnabled(process.env);
  // Build BEFORE the bind (the pages must exist to serve); publish only AFTER it, in the background
  // (lib/companion-publish-async.mjs) — a slow or stuck wrangler never delays "serving" again.
  let built = false;
  if (!argv.includes("--no-build")) {
    const t0 = Date.now();
    console.log("[companion] building site…");
    try {
      buildSite(resolve(root, COMPANION_DIR));
      built = true;
      console.log(`[companion] site built in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    } catch (e) {
      console.error("[companion] build skipped:", e.message);
    }
  }
  const cleanup = () => {
    try {
      deregister(subdomain);
    } catch {
      /* best effort */
    }
    clearServeState(root);
  };
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
  // Built ONCE, before the bind. It claims the studio's private space WITHOUT a token (mint: false):
  // the Companion never holds the host lock, so it never mints one; the link it prints is the
  // running host's (lib/companion-studio-link.mjs). A studio that cannot mount is reported and
  // skipped: a Companion with no Sprite Studio is a working Companion.
  let spriteStudio = null;
  try {
    spriteStudio = spriteStudioContext({ root, port: preferredPort, mint: false });
  } catch (e) {
    console.error(`[companion] art studio not mounted: ${e.message}`);
  }
  startWithRegistry({ root, preferredPort, subdomain, register: cfEnabled, spriteStudio })
    .then(async ({ port, registered }) => {
      const url = `http://127.0.0.1:${port}/${COMPANION_DIR}/index.html`;
      // Record {pid, port, url} so `--status` (and anything about to hand the user a
      // link) can prove the server is up instead of assuming it survived.
      writeServeState({ pid: process.pid, port, url, startedAt: new Date().toISOString() }, root);
      console.log(`[companion] serving ${root}`);
      console.log(`[companion] open  ${url}`);
      // The port is learned at bind time (`preferredPort` may have been taken); the gate reads it.
      if (spriteStudio) spriteStudio.port = port;
      // The running Studio host's link, printed to this terminal only (never logged or mirrored).
      console.log(await studioLinkLine(root));
      if (registered) {
        const pub = publicUrl(process.env);
        if (pub)
          console.log(`[companion] public ${pub}  (via Cloudflare; subdomain "${subdomain}")`);
        console.log(
          `[companion] registered "${subdomain}" -> 127.0.0.1:${port} (COMPANION_CLOUDFLARE_ENABLED)`,
        );
        // Auto-provision this project's per-host DNS route to the shared tunnel — so
        // enabling the flag is the ONLY per-project step. Best-effort; never fatal.
        const dns = ensureDnsRoute({ subdomain, env: process.env });
        console.log(
          dns.ok
            ? `[companion] dns ${dns.host} -> tunnel (${dns.message})`
            : `[companion] dns not auto-provisioned: ${dns.message}`,
        );
      } else {
        console.log(
          `[companion] local only — set COMPANION_CLOUDFLARE_ENABLED=true to expose via Cloudflare`,
        );
      }
      console.log(`[companion] replies -> ${REPLIES_PATH} (Ctrl+C to stop)`);
      if (built && cfEnabled) startBackgroundPublish({ root, subdomain, env: process.env });
    })
    .catch((e) => {
      console.error(`[companion] failed to start: ${e.message}`);
      process.exit(1);
    });
}
