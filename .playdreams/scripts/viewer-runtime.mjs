// The Art Studio 3D viewer's runtime, downloaded on first use (plan 2026-12-09 §4.1, §4.1a). The
// repo ships only viewer-inventory.json (paths, sizes, sha256); the three.js files are fetched into
// the project's own cache, verified, and served through the shell's extra asset map.
//
//   cacheDir(home)                       .playdreams/var/cache/viewer/three-<version>/
//   viewerStatus(home, groups?) -> { state: ready | fetching | offline | failed | needs-fetch,
//                                    done, total, reason?, groups: { <group>: state } }
//   requestViewer(home, groups?, opts?) -> status   starts one background job; never waits
//   viewerJob(home) -> Promise | null                 the running job (tests)
//   serveCheck(home, path) -> Promise<boolean>        group complete AND the file re-hashed once
//                                                     per process (a mismatch deletes it + marker)
//   registerViewerAssets()                           the "viewer" asset map + import map
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { projectIdentity } from "./lib/art-project.mjs";
import { registerAssetMap } from "./sprite-studio-shell-assets.mjs";
import { fetchOne, sourcesOf } from "./viewer-fetch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHIPPED = Object.freeze(
  JSON.parse(fs.readFileSync(join(HERE, "viewer-inventory.json"), "utf8")),
);
export const BASE_GROUPS = Object.freeze(["core", "gltf", "view", "meshopt"]);
const jobs = new Map(); // home -> { promise, groups: Set, done, total }
const results = new Map(); // `${home}\0${group}` -> { state: offline | failed, reason }
const verified = new Map(); // abs -> "size:mtimeMs" (re-hashed once per process)
// Live bindings: setViewerInventory (a test seam) swaps the pinned list for a small fixture.
export let INVENTORY;
export let GROUP_NAMES;
let BY_PATH;
export function setViewerInventory(inv = SHIPPED) {
  INVENTORY = inv;
  GROUP_NAMES = Object.freeze([...new Set(inv.files.map((f) => f.group))]);
  BY_PATH = new Map(inv.files.map((f) => [f.path, f]));
  jobs.clear();
  results.clear();
  verified.clear();
}
setViewerInventory();
const JOB_TIMEOUT_MS = 180_000;
const LOCK_STALE_MS = 5 * 60_000;

export const cacheRoot = (home) => join(home, ".playdreams", "var", "cache", "viewer");
export const cacheDir = (home) => join(cacheRoot(home), `three-${INVENTORY.version}`);
const markerOf = (home, g) => join(cacheDir(home), `${g}.complete.json`);
const fileAbs = (home, f) => join(cacheDir(home), ...f.path.split("/"));
const filesOf = (g) => INVENTORY.files.filter((f) => f.group === g);
export const groupBytes = (groups) =>
  groups.reduce((n, g) => n + filesOf(g).reduce((k, f) => k + f.bytes, 0), 0);

function complete(home, g) {
  try {
    const m = JSON.parse(fs.readFileSync(markerOf(home, g), "utf8"));
    return m?.version === INVENTORY.version;
  } catch {
    return false;
  }
}

function dropGroup(home, g) {
  fs.rmSync(markerOf(home, g), { force: true });
}

export function viewerStatus(home, groups = BASE_GROUPS) {
  const want = groups.filter((g) => GROUP_NAMES.includes(g));
  const job = jobs.get(home);
  const per = {};
  for (const g of want) {
    if (complete(home, g)) per[g] = "ready";
    else if (job?.groups.has(g)) per[g] = "fetching";
    else per[g] = results.get(`${home}\0${g}`)?.state ?? "needs-fetch";
  }
  const states = Object.values(per);
  const pick = ["fetching", "offline", "failed", "needs-fetch"].find((s) => states.includes(s));
  const out = { state: pick ?? "ready", groups: per, total: groupBytes(want), done: 0 };
  if (job && pick === "fetching") Object.assign(out, { done: job.done, total: job.total });
  const badGroup = want.find((g) => per[g] === "offline" || per[g] === "failed");
  const bad = badGroup ? results.get(`${home}\0${badGroup}`) : null;
  if (bad && (pick === "offline" || pick === "failed")) out.reason = bad.reason;
  return out;
}

export const viewerJob = (home) => jobs.get(home)?.promise ?? null;

/** One host per project downloads: an exclusive lock file with a stale-owner timeout. */
function takeLock(home) {
  const path = join(cacheRoot(home), ".lock");
  fs.mkdirSync(cacheRoot(home), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(path, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx" });
      return () => fs.rmSync(path, { force: true });
    } catch {
      const st = fs.statSync(path, { throwIfNoEntry: false });
      if (st && Date.now() - st.mtimeMs < LOCK_STALE_MS) return null;
      fs.rmSync(path, { force: true });
    }
  }
  return null;
}

async function fetchGroup(home, g, sources, job, opts) {
  let last = null;
  for (const source of sources) {
    try {
      for (const f of filesOf(g)) {
        const abs = fileAbs(home, f);
        const st = fs.statSync(abs, { throwIfNoEntry: false });
        if (st?.size === f.bytes && (await shaOf(abs)) === f.sha256) {
          job.done += f.bytes;
          continue;
        }
        await fetchOne(source, f, abs, { ...opts, onBytes: (n) => (job.done += n) });
      }
      const marker = {
        version: INVENTORY.version,
        source: source.kind === "dir" ? "dir" : source.host,
        at: Date.now(),
      };
      fs.writeFileSync(markerOf(home, g), JSON.stringify(marker)); // written last
      results.delete(`${home}\0${g}`);
      return;
    } catch (e) {
      last = e;
      if (e?.code === "ABORTED") break;
    }
  }
  const offline = last?.code === "OFFLINE";
  results.set(`${home}\0${g}`, {
    state: offline ? "offline" : "failed",
    reason: offline
      ? "no internet connection"
      : sources.length
        ? String(last?.message ?? "download failed")
        : "artStudio.viewerRuntime is not valid",
  });
}

function removeOldVersions(home) {
  if (!complete(home, "core")) return;
  for (const n of fs.readdirSync(cacheRoot(home)))
    if (n.startsWith("three-") && n !== `three-${INVENTORY.version}`)
      fs.rmSync(join(cacheRoot(home), n), { recursive: true, force: true });
}

async function runJob(home, job, opts) {
  const release = takeLock(home);
  if (!release) return; // another studio host of this project is downloading: its markers land
  const signal = AbortSignal.timeout(JOB_TIMEOUT_MS);
  try {
    const sources = sourcesOf(home, INVENTORY.version, opts.cfg);
    for (const g of [...job.groups])
      if (!complete(home, g)) await fetchGroup(home, g, sources, job, { ...opts, signal });
    removeOldVersions(home);
  } finally {
    release();
  }
}

export function requestViewer(home, groups = BASE_GROUPS, opts = {}) {
  const want = [...new Set([...BASE_GROUPS, ...groups])].filter(
    (g) => GROUP_NAMES.includes(g) && !complete(home, g),
  );
  if (!want.length) return viewerStatus(home, groups);
  const running = jobs.get(home);
  const fresh = want.filter((g) => !running?.groups.has(g));
  if (fresh.length) {
    for (const g of fresh) results.delete(`${home}\0${g}`);
    const job = {
      groups: new Set([...(running?.groups ?? []), ...fresh]),
      done: running?.done ?? 0,
      total: groupBytes(want),
    };
    const after = running?.promise ?? Promise.resolve();
    job.promise = after
      .then(() => runJob(home, job, opts))
      .catch(() => {})
      .finally(() => {
        if (jobs.get(home) === job) jobs.delete(home);
      });
    jobs.set(home, job);
  }
  return viewerStatus(home, groups);
}

async function shaOf(abs) {
  const h = createHash("sha256");
  for await (const c of fs.createReadStream(abs)) h.update(c);
  return h.digest("hex");
}

export async function serveCheck(home, path) {
  const f = BY_PATH.get(path);
  if (!f || !complete(home, f.group)) return false;
  const abs = fileAbs(home, f);
  const st = fs.statSync(abs, { throwIfNoEntry: false });
  const fact = st ? `${st.size}:${st.mtimeMs}` : null;
  if (fact && verified.get(abs) === fact) return true;
  if (st?.size === f.bytes && (await shaOf(abs).catch(() => null)) === f.sha256) {
    verified.set(abs, fact);
    return true;
  }
  fs.rmSync(abs, { force: true }); // tampered or gone: refetched on the next open
  dropGroup(home, f.group);
  verified.delete(abs);
  return false;
}

export const VIEWER_PREFIX = "viewer";
const homeOf = (ctx) => projectIdentity(ctx.repoRoot).home; // the cache is the project's, any checkout
let unregister = null;
export function registerViewerAssets() {
  if (unregister) return unregister;
  const files = {};
  for (const f of INVENTORY.files) files[`three/${f.path}`] = f.path;
  unregister = registerAssetMap(VIEWER_PREFIX, {
    files,
    root: (ctx) => (typeof ctx?.repoRoot === "string" ? cacheDir(homeOf(ctx)) : null),
    gate: (suffix, _abs, ctx) => serveCheck(homeOf(ctx), suffix.slice("three/".length)),
    imports: { three: "three/build/three.module.js", "three/addons/": "three/examples/jsm/" },
  });
  return unregister;
}
