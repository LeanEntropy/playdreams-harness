// Vite dev-server lifecycle manager for the web engine lane (Phaser/three.js
// prototypes). Every prototype is an explicit `--dir <abs>` — there is no
// "current" server; the registry keys on the resolved directory.
//
//   node web-dev-server.mjs <start|stop|status|url> --dir <absPrototypeDir>
//
// State: `.playdreams/var/web/dev-servers.json` (atomic temp+rename writes, mirrors
// companion-registry.mjs's pattern). Logs: `.playdreams/var/web/logs/<slug>.log`.
// Stale entries (dead PID, or a failed health check) are pruned on every command —
// a crashed `npm run dev` never wedges the registry.
//
// Also exports the low-level process/port helpers (`spawnNpmScriptDetached`,
// `waitForLogUrl`, `probeCommonPorts`, `healthCheck`, `killTree`) so run-web-smoke.mjs
// and web-run-util.mjs can reuse them for the ephemeral `npm run preview` boot in
// dist mode without duplicating the port-detection logic.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnCmdApart, spawnCmdDetached, spawnSync } from "./lib/env-child.mjs";
import { clientGuard } from "./lib/env-client-guard.mjs";
import { inCodexSession } from "./lib/host.mjs";
import { endListener } from "./lib/port-owner.mjs";
import { captureLease, closeLease, readLeases, removeLease } from "./lib/proc-lease.mjs";
import { VAR_DIR } from "./paths.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const HARNESS_ROOT = path.resolve(here, "..", "..");
export const WEB_STATE_DIR = path.join(HARNESS_ROOT, VAR_DIR, "web");
export const REGISTRY_PATH = path.join(WEB_STATE_DIR, "dev-servers.json");
export const LOG_DIR = path.join(WEB_STATE_DIR, "logs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── registry (dir -> {dir, pid, port, url, startedAt, logPath}) ──

// Case-insensitive on Windows (paths differing only in case are the same dir).
export function keyFor(dir) {
  const abs = path.resolve(dir);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

export function readRegistry(regPath = REGISTRY_PATH) {
  if (!existsSync(regPath)) return {};
  try {
    return JSON.parse(readFileSync(regPath, "utf8"));
  } catch {
    return {};
  }
}

export function writeRegistry(reg, regPath = REGISTRY_PATH) {
  mkdirSync(path.dirname(regPath), { recursive: true });
  const tmp = `${regPath}.tmp`;
  writeFileSync(tmp, JSON.stringify(reg, null, 2) + "\n");
  renameSync(tmp, regPath); // atomic-ish replace
}

export function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  } // EPERM = exists but not ours
}

// Any HTTP response (even a 4xx) means the server is up and answering.
export function healthCheck(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (!done) {
        done = true;
        resolve(ok);
      }
    };
    let req;
    try {
      req = http.get(url, (res) => {
        res.resume();
        finish(true);
      });
    } catch {
      finish(false);
      return;
    }
    req.on("error", () => finish(false));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(false);
    });
  });
}

// Poll healthCheck until it passes or timeoutMs elapses.
export async function waitHealthy(url, { timeoutMs = 20000, healthIntervalMs = 300 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await healthCheck(url, 800)) return true;
    await sleep(healthIntervalMs);
  }
  return false;
}

// Bind an ephemeral port, read what the OS assigned, release it immediately. We
// then force the spawned Vite process onto THIS exact port (--port/--strictPort),
// turning "did it start" into one deterministic health check instead of scraping
// stdout. Two confirmed environment issues drove this: (1) on Windows, a
// `detached:true` child's stdio redirected to a log fd/file silently drops ALL
// output — the process boots and serves fine, but nothing ever reaches the log,
// so waitForLogUrl always times out; (2) Vite's default `localhost` bind prefers
// the IPv6 loopback ([::1]) here, which an IPv4-only health check never reaches.
// `--host 127.0.0.1` pins it to IPv4. waitForLogUrl/probeCommonPorts remain below
// as a fallback for a non-standard dev/preview script that ignores these flags.
export function pickFreePort(host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, host, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// Drop dead-PID entries always; drop health-failed entries too when `checkHealth`
// (default). Persists the pruned registry so staleness never accumulates.
export async function pruneRegistry(regPath = REGISTRY_PATH, { checkHealth = true } = {}) {
  const reg = readRegistry(regPath);
  const out = {};
  for (const [key, e] of Object.entries(reg)) {
    if (!pidAlive(e.pid)) continue;
    if (checkHealth && !(await healthCheck(e.url).catch(() => false))) continue;
    out[key] = e;
  }
  writeRegistry(out, regPath);
  return out;
}

// ── process spawn / port detection (shared with web-run-util.mjs's preview boot) ──

export function slugForDir(dir) {
  const abs = path.resolve(dir);
  const base =
    path
      .basename(abs)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "prototype";
  const hash = createHash("sha1").update(abs).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}

// Spawn `npm run <script>` detached, with combined stdout+stderr appended to a log
// file (so port-detection can poll the file instead of holding a live stream open).
// The log starts empty: an address left by an earlier run is not this server's.
// Windows: killTree uses `taskkill /PID <pid> /T /F` to reach the npm/node/vite tree below
// the immediate child (lib/env-child.mjs spawnCmdDetached's node launcher). POSIX: `detached:true`
// makes this pid a new process-group leader, so `kill(-pid)` reaches the whole tree.
export function spawnNpmScriptDetached(
  dir,
  script,
  label,
  extraArgs = [],
  extraEnv = null,
  scrub = [],
) {
  mkdirSync(LOG_DIR, { recursive: true });
  const logPath = path.join(LOG_DIR, `${label}.log`);
  writeFileSync(logPath, "");
  const args = ["run", script, ...(extraArgs.length ? ["--", ...extraArgs] : [])];
  if (process.platform === "win32" && inCodexSession()) {
    const env = { ...process.env, ...extraEnv };
    const child = spawnCmdApart("npm", args, { cwd: dir, logPath, scrub, env });
    return { pid: child.pid, logPath, child };
  }
  const fd = openSync(logPath, "a");
  const child = spawnCmdDetached("npm", args, {
    cwd: dir,
    stdio: ["ignore", fd, fd],
    scrub, // the client guard's resolver result: publisher-declared names, not only the registry
    ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
  });
  closeSync(fd);
  child.unref();
  return { pid: child.pid, logPath, child };
}

// The Vite CLI flags that make port detection deterministic (see pickFreePort's
// comment): bind exactly `port` on IPv4 loopback, and fail loudly rather than
// silently hopping to another port if it's somehow already taken.
export function forcedPortArgs(port) {
  return ["--port", String(port), "--strictPort", "--host", "127.0.0.1"];
}

/** `port`: the one given to this server, for when Windows refuses to end the whole tree. */
export function killTree(pid, port) {
  if (!pid) return;
  if (process.platform === "win32") {
    const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    if (r.status !== 0) endListener(port);
  } else {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }
}

const LOCAL_URL_RE = /Local:\s*(https?:\/\/[^\s]+)/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional — strips ANSI color codes
const ANSI_RE = /\x1b\[[0-9;]*m/g;

// Pure: pull Vite's "➜  Local:   http://localhost:PORT/" URL out of accumulated log
// text. Vite colorizes this line — the port number itself is often wrapped mid-string
// in ANSI codes (e.g. "http://localhost:\x1b[1m5173\x1b[22m/"), so strip them first or
// the URL capture group comes out mangled/unmatched.
export function parseViteUrl(logText) {
  const clean = String(logText ?? "").replace(ANSI_RE, "");
  const m = LOCAL_URL_RE.exec(clean);
  return m ? m[1].replace(/\/+$/, "") : null;
}

// Poll the log file for Vite's printed URL. Returns null on timeout (caller falls
// back to probeCommonPorts).
export async function waitForLogUrl(logPath, { timeoutMs = 20000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(logPath)) {
      const url = parseViteUrl(readFileSync(logPath, "utf8"));
      if (url) return url;
    }
    await sleep(intervalMs);
  }
  return null;
}

// Fallback when the log never yielded a parseable "Local:" line (custom Vite
// logger, a config that changes the banner, ...): probe the common port range
// directly. `basePort` defaults to Vite dev's default (5173); pass 4173 for preview.
export async function probeCommonPorts({
  host = "127.0.0.1",
  basePort = 5173,
  count = 20,
  timeoutMs = 500,
} = {}) {
  for (let i = 0; i < count; i++) {
    const url = `http://${host}:${basePort + i}/`;
    if (await healthCheck(url, timeoutMs)) return url;
  }
  return null;
}

// ── lifecycle ──

// HMR is a live-RELOAD channel. While the harness owns the dev server (smoke /
// capture) a parallel agent saving a source file destroys the page's execution
// context mid-run — which surfaces as a blank or wrong frame, not as a race. We
// run parallel dispatches, so the harness turns HMR off for its own runs via this
// env var; the template's vite.config.ts reads it and a human `npm run dev`
// (which never sets it) keeps HMR.
export const NO_HMR_ENV = "PLAYDREAMS_NO_HMR";
const LEASE_KIND = "web-dev-server";

/**
 * Start (or reuse) the dev server of `dir`. `ownOnly`: accept only an address that is certainly this
 * server's, the forced port or the one in its own log, never a server found by looking around.
 */
export async function startServer(dir, opts = {}) {
  await pruneRegistry(REGISTRY_PATH);
  const key = keyFor(dir);
  const existing = readRegistry()[key];
  if (existing?.probed && opts.ownOnly)
    return {
      ok: false,
      reused: false,
      error: `the server at ${existing.url} may belong to another project: its address was found by looking for one. Stop this game's dev server and try again`,
    };
  if (existing) return { ok: true, reused: true, ...existing };
  const guard = clientGuard(dir, { command: "serve", mode: "development" });
  if (!guard.ok) return { ok: false, reused: false, error: guard.error };

  const noHmr = !!opts.noHmr;
  const port = await pickFreePort();
  const forcedUrl = `http://127.0.0.1:${port}/`;
  const slug = slugForDir(dir);
  const { pid, logPath, child } = spawnNpmScriptDetached(
    dir,
    "dev",
    slug,
    forcedPortArgs(port),
    noHmr ? { [NO_HMR_ENV]: "1" } : null,
    guard.result?.scrub,
  );
  // Owned-process lease (lib/proc-lease.mjs): a later `stop` kills only this exact process.
  await captureLease(child, { root: HARNESS_ROOT, kind: LEASE_KIND, id: slug, group: true });

  const exited = () => child.exitCode != null || child.signalCode != null;
  let url = (await waitHealthy(forcedUrl, opts)) ? forcedUrl : null;
  let probed = false;
  if (!url && !exited()) {
    // Rare: the dev script didn't honor --port/--host/--strictPort (a non-standard
    // template) — fall back to log-scraping / probing the default Vite range.
    url = await waitForLogUrl(logPath, opts);
    if (!url && !opts.ownOnly) {
      url = await probeCommonPorts(opts);
      probed = !!url;
    }
  }
  if (!url || exited()) {
    // The launching process still holds the child: its pid is ours until its exit is observed.
    if (!exited()) killTree(pid, port);
    removeLease(HARNESS_ROOT, LEASE_KIND, slug);
    return {
      ok: false,
      reused: false,
      error: `dev server did not become reachable within timeout (see ${logPath})`,
    };
  }
  const actualPort = Number(new URL(url).port || 80);
  const entry = {
    dir: path.resolve(dir),
    pid,
    port: actualPort,
    url,
    noHmr,
    ...(probed ? { probed } : {}),
    startedAt: new Date().toISOString(),
    logPath,
  };
  const reg = readRegistry();
  reg[key] = entry;
  writeRegistry(reg);
  return { ok: true, reused: false, ...entry };
}

export async function stopServer(dir) {
  const key = keyFor(dir);
  const reg = readRegistry();
  const entry = reg[key];
  if (!entry) return { ok: true, stopped: false, reason: "not registered" };
  // Kill only what this harness started: the lease's identity must still match the live process.
  const id = slugForDir(entry.dir);
  const lease = readLeases(HARNESS_ROOT, { kind: LEASE_KIND }).leases.find(
    (l) => l.id === id && l.pid === entry.pid,
  );
  const closed = lease ? await closeLease(lease) : { verdict: "unverifiable" };
  const { verdict } = closed;
  if (verdict !== "unverifiable") removeLease(HARNESS_ROOT, LEASE_KIND, id);
  const about = { verdict, dir: entry.dir, pid: entry.pid };
  // Asked, not assumed: ending the process that was started need not end the server below it.
  // The process was proven to be ours, but Windows did not end what runs below it.
  if (closed.survivors && endListener(entry.port)) closed.killed = true;
  const answers = await healthCheck(entry.url);
  if (!answers) {
    delete reg[key];
    writeRegistry(reg);
  }
  let error = null;
  if (answers)
    error = `the dev server at ${entry.url} is still running and keeps the game's folder in use. End it by hand: it is the process on port ${entry.port}`;
  else if (closed.survivors && !closed.killed)
    error = "part of the dev server is still running and may keep the game's folder in use";
  else if (verdict === "unverifiable" && pidAlive(entry.pid))
    error = `process ${entry.pid} is running, but could not be identified as this dev server, so it was left alone`;
  if (error) return { ok: false, stopped: false, error, ...about };
  return { ok: true, stopped: !!closed.killed, ...about };
}

export async function statusServer(dir) {
  await pruneRegistry(REGISTRY_PATH);
  const entry = readRegistry()[keyFor(dir)];
  return entry
    ? { ok: true, running: true, ...entry }
    : { ok: true, running: false, dir: path.resolve(dir) };
}

export async function urlForDir(dir) {
  const s = await statusServer(dir);
  return s.running ? s.url : null;
}

// ── CLI ──

function usage() {
  console.error("usage: node web-dev-server.mjs <start|stop|status|url> --dir <absPrototypeDir>");
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const dirIdx = rest.indexOf("--dir");
  const dir = dirIdx >= 0 ? rest[dirIdx + 1] : null;
  if (!cmd || !dir) {
    usage();
    process.exit(1);
  } else {
    (async () => {
      try {
        if (cmd === "start") {
          const r = await startServer(dir);
          console.log(JSON.stringify(r));
          process.exit(r.ok ? 0 : 1);
        } else if (cmd === "stop") {
          const r = await stopServer(dir);
          console.log(JSON.stringify(r));
          process.exit(r.ok ? 0 : 1);
        } else if (cmd === "status") {
          const r = await statusServer(dir);
          console.log(JSON.stringify(r));
          process.exit(0);
        } else if (cmd === "url") {
          const u = await urlForDir(dir);
          if (u) {
            console.log(u);
            process.exit(0);
          } else {
            console.error("no running dev server for this dir");
            process.exit(1);
          }
        } else {
          usage();
          process.exit(1);
        }
      } catch (e) {
        console.error(String(e.stack || e));
        process.exit(1);
      }
    })();
  }
}
