#!/usr/bin/env node
// "A newer harness is available" — one SessionStart banner line, information only: never blocks,
// never prompts, never updates anything.
//
// ZERO WALL TIME AT SESSION START. The banner (updateBanner) only READS a small cache. When that
// cache is older than TTL_MS it fires the ONE detached refresh-scheduler.mjs child (its
// `harness-update` job runs refresh() below) and moves on; the child does the network call and
// rewrites the cache, so the NEXT session announces what it found. The first session after install
// therefore says nothing — the price of never waiting on the network. (`--refresh` still runs the
// fetch directly, for a child an older banner started.)
//
// "Latest" is what /update-playdreams-harness would install: `templateVersion` in main's
// .playdreams/template-manifest.json of the source update-harness.mjs resolves (its resolveSource —
// the recorded source, else the repo stamped in .playdreams/update-source.json, else the dev repo).
// The dev repo is org-private, so its request is authenticated with GITHUB_TOKEN / GH_TOKEN, else the
// token the user's own git credential helper already holds for github.com (the same access the
// updater's `git fetch` uses; never prompts). A public stamp (private: false) sends no token.
// No token, offline, rate-limited, timed out, malformed: nothing is written and nothing printed.
//
// Once per session: only a `startup` SessionStart announces, and each announced session_id is
// recorded, so /clear, compact and resume never repeat it. Off-switch: config `updateCheck.enabled`.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { launchScheduler } from "./lib/refresh-launch.mjs";
import { parseReleases } from "./lib/release-notes.mjs";
import { isRetiredRepo } from "./lib/retired-repos.mjs";
import { HARNESS_VERSION_FILE, STATE_DIR } from "./paths.mjs";

export const UPDATE_CHECK_CACHE = `${STATE_DIR}/update-check.json`;
export const TTL_MS = 12 * 60 * 60 * 1000;
export const RETRY_MS = 60 * 60 * 1000; // after a failed refresh, wait this long before another
export const FETCH_TIMEOUT_MS = 1500;
const MANIFEST = ".playdreams/template-manifest.json";
const MAX_ANNOUNCED = 20;

/** "1.2.3" / "v1.2.3" -> [1,2,3]; a pre-release, a partial or anything else -> null. */
export function parseVersion(s) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(s ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True only when `latest` is a release strictly greater than `installed`. */
export function isNewer(latest, installed) {
  const a = parseVersion(latest);
  const b = parseVersion(installed);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

export function updateLine(latest, installed) {
  return `[update] New PlayDreams Harness version available: v${latest} (you have v${installed}). To update, run /update-playdreams-harness`;
}

// Tolerates a UTF-8 BOM (Windows PowerShell 5.1 writes one); throws on anything unparseable.
const readJson = (p) => JSON.parse(nodeFs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));

export function updateCheckEnabled(root) {
  try {
    const cfg = readJson(nodePath.join(root, ".playdreams/config.json"));
    return cfg?.updateCheck?.enabled !== false;
  } catch {
    return true;
  }
}

export function readCache(root) {
  try {
    const c = readJson(nodePath.join(root, UPDATE_CHECK_CACHE));
    return c && typeof c === "object" && !Array.isArray(c) ? c : {};
  } catch {
    return {};
  }
}

function writeCache(root, data) {
  const p = nodePath.join(root, UPDATE_CHECK_CACHE);
  nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  nodeFs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  nodeFs.renameSync(tmp, p);
}

const age = (now, iso) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? now - t : Number.POSITIVE_INFINITY;
};

/** Fire the refresh scheduler detached (once per process); the session never waits on it. */
export function spawnRefreshDetached(root) {
  launchScheduler(root);
}

/** Fire the detached refresh when the cache is stale (and no recent attempt). True when it fired. */
export function maybeRefresh(root, { now = Date.now(), spawnRefresh = spawnRefreshDetached } = {}) {
  try {
    const cache = readCache(root);
    if (age(now, cache.checkedAt) <= TTL_MS || age(now, cache.attemptedAt) <= RETRY_MS)
      return false;
    writeCache(root, { ...cache, attemptedAt: new Date(now).toISOString() });
    spawnRefresh(root);
    return true;
  } catch {
    return false; // a refresh that cannot start is retried later
  }
}

/**
 * The banner line, or null. Synchronous, local-only; may fire a detached refresh. Never throws.
 * `source` is SessionStart's (startup|resume|clear|compact); only startup announces.
 */
export function updateBanner(
  root,
  { installed, sessionId, source, now = Date.now(), spawnRefresh = spawnRefreshDetached } = {},
) {
  try {
    if (!updateCheckEnabled(root)) return null;
    const cache = readCache(root);
    maybeRefresh(root, { now, spawnRefresh });
    if (source && source !== "startup") return null;
    if (!isNewer(cache.latest, installed)) return null;
    const announced = Array.isArray(cache.announced) ? cache.announced : [];
    if (sessionId) {
      if (announced.includes(sessionId)) return null;
      const next = [...announced, sessionId].slice(-MAX_ANNOUNCED);
      writeCache(root, { ...readCache(root), announced: next });
    }
    return updateLine(cache.latest, installed);
  } catch {
    return null;
  }
}

/** {owner, repo} for a github.com https/ssh URL; null for any other host. */
export function githubRepo(url) {
  const m = /github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(String(url ?? ""));
  return m ? { owner: m[1], repo: m[2] } : null;
}

const realGit = (args, input) =>
  execFileSync("git", args, {
    input,
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    // No prompt of any kind — terminal, askpass or credential-manager GUI.
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
      GIT_ASKPASS: "",
      SSH_ASKPASS: "",
    },
  });

/** A github.com token: env first, then the git credential helper. null when none. Never throws. */
export function resolveToken({ env = process.env, gitRunner = realGit } = {}) {
  const fromEnv = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (fromEnv) return fromEnv;
  try {
    const out = gitRunner(
      ["-c", "credential.interactive=never", "credential", "fill"],
      "protocol=https\nhost=github.com\n\n",
    );
    return /^password=(.+)$/m.exec(String(out))?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

function versionFromManifestText(text) {
  try {
    const v = JSON.parse(text)?.templateVersion;
    return parseVersion(v) ? String(v).replace(/^v/, "") : null;
  } catch {
    return null;
  }
}

/** The latest release version at `source`, or null on ANY failure. Hard timeout on the network. */
export async function fetchLatestVersion(opts = {}) {
  const text = await fetchManifestText(opts);
  return text == null ? null : versionFromManifestText(text);
}

/** The raw template-manifest text at `source`, or null on ANY failure. */
export async function fetchManifestText({
  source,
  fetchFn = globalThis.fetch,
  token = null,
  timeoutMs = FETCH_TIMEOUT_MS,
} = {}) {
  try {
    if (source?.kind === "local")
      return nodeFs.readFileSync(nodePath.join(source.value, MANIFEST), "utf8");
    const gh = githubRepo(source?.value);
    if (!gh || typeof fetchFn !== "function") return null;
    const url = `https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${MANIFEST}?ref=main`;
    const headers = {
      Accept: "application/vnd.github.raw+json",
      "User-Agent": "playdreams-harness-update-check",
    };
    if (token && !isRetiredRepo(source.value, source)) headers.Authorization = `Bearer ${token}`;
    const ctrl = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        ctrl.abort();
        resolve(null);
      }, timeoutMs);
    });
    const work = (async () => {
      const res = await fetchFn(url, { headers, signal: ctrl.signal });
      if (!res?.ok) return null;
      return String(await res.text());
    })().catch(() => null);
    const v = await Promise.race([work, timeout]);
    clearTimeout(timer);
    return v;
  } catch {
    return null;
  }
}

// The updater's own source resolution, so the check names exactly what an update would install.
// Loaded lazily (it is heavy) and only in the detached child — never on the banner path.
async function updaterSource(root) {
  try {
    const { resolveSource, readUpdateSource } = await import("./update-harness.mjs");
    let recorded = null;
    try {
      recorded = readJson(nodePath.join(root, HARNESS_VERSION_FILE));
    } catch {
      /* no marker — the updater's default source */
    }
    // readUpdateSource is newer than some installed updaters: absent → the legacy default repo.
    const stamp = typeof readUpdateSource === "function" ? readUpdateSource(root) : null;
    const src = resolveSource({ distribution: stamp?.distribution }, recorded, stamp?.repo);
    if (!stamp || src.value !== stamp.repo) return src; // own repo: distribution + no-auth flag
    return { ...src, distribution: stamp.distribution, public: !stamp.private };
  } catch {
    return null;
  }
}

/** The detached child's job: fetch latest, rewrite the cache on success. Never throws. */
export async function refresh(
  root,
  { now = Date.now(), fetchFn, source, env = process.env, gitRunner = realGit } = {},
) {
  try {
    const src = source ?? (await updaterSource(root));
    if (!src) return null;
    const token = src.kind === "local" || src.public ? null : resolveToken({ env, gitRunner });
    const text = await fetchManifestText({ source: src, fetchFn, token });
    const latest = text == null ? null : versionFromManifestText(text);
    if (!latest) return null;
    const checkedAt = new Date(now).toISOString();
    writeCache(root, { ...readCache(root), latest, checkedAt, releases: parseReleases(text) });
    return latest;
  } catch {
    return null;
  }
}

/**
 * Record a release version learned elsewhere — the telemetry collector's sync response (plan 1.4) —
 * so an install with no GitHub token still gets the banner. Only ever moves `latest` FORWARD, and
 * leaves `checkedAt` alone so the authoritative GitHub refresh keeps its own schedule. Returns
 * true when the cache changed. Never throws.
 */
export function recordLatest(root, latest, { now = Date.now() } = {}) {
  try {
    if (!parseVersion(latest)) return false;
    const v = String(latest).trim().replace(/^v/, "");
    const cache = readCache(root);
    if (cache.latest && !isNewer(v, cache.latest)) return false;
    writeCache(root, {
      ...cache,
      latest: v,
      latestFrom: "telemetry",
      latestAt: new Date(now).toISOString(),
    });
    return true;
  } catch {
    return false;
  }
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--root");
  const root = at >= 0 && argv[at + 1] ? argv[at + 1] : process.cwd();
  if (argv.includes("--refresh") && updateCheckEnabled(root)) await refresh(root);
  process.exit(0);
}
