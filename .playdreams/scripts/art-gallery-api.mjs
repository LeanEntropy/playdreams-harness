// Art gallery HTTP surface under /api/art-studio/gallery. Dispatched BEFORE sprite-studio-api.mjs
// (which declines GALLERY_PATHS). A path this module does not own is DECLINED — false, nothing written.
// EVERY route passes checkRequest (token, exact Host; mutations also Origin + JSON content type).
//
//   GET  gallery?offset&limit&category&kind&origin&actor&model&from&to&text&versions&sort
//               (legacy location / inBuild / inProgress → category)  -> { ok, total, items }
//   GET  gallery/facets[?filters]  -> { ok, facets, scan, registryRev, starsRev, index }
//                                     each count over the items matching every OTHER filter (G8)
//   GET  gallery/item/<artId>      -> { ok, record, location, inBuild, missing, changed, children,
//                                       pathId, pending, starred, source }
//   GET  gallery/file/<artId>      -> the bytes (ETag), or 409 { ok: false, changed, supersededBy }
//   GET  gallery/ref/<sha256>[/info] -> a ref's bytes, or where it lives (art-gallery-ref-route.mjs)
//   GET  gallery/asset/<pathId>    -> the versions of one logical asset  (art-gallery-versions.mjs)
//   GET  gallery/version|preview/<pathId>/<sha256>, gallery/targets  (art-gallery-version-routes)
//   GET  gallery/branch-preview/<pathId>/<gitId>?s=  a branch-only version's preview (G7)
//   POST gallery/model-thumb/<pathId>/<sha>?rev&deps&mode  raw image/png (art-model-thumbs)
//   POST gallery/rescan            -> { ok, added: artId[], superseded, complete, index }
//   POST gallery/import            -> import a version into the tab's edit target (art-gallery-import-route)
//   POST gallery/delete, GET gallery/trash, POST gallery/trash/empty  (art-gallery-delete-route)
//   POST gallery/ignore-folder     -> add the folder to Ignored folders (art-gallery-ignore-route)
//   POST gallery/star { artId, starred } -> star or unstar (art-gallery-star-route, art-stars)
//   POST gallery/source { artId, kind, parent?, note? } -> set the source (art-gallery-source-route)
//
// FRESHNESS (art-registry-refresh.mjs): facets — the call every gallery load makes first — runs the
// shared budgeted refresh before it reads, and says whether it finished; the page polls it quietly
// until it has. Rescan is the same refresh with a larger budget.
//
// MEDIA BY ID, NEVER BY PATH, AND ONLY WHEN THE BYTES MATCH (Decision 10). The path comes from the
// index; it must realpath-resolve to itself inside the repo (no symlink or junction anywhere on the
// way) and carry an allowlisted media extension, else 404 with nothing read. A set verifies EVERY
// member and serves its FIRST member. A non-served member's current sha comes from the scan cache
// when size and mtime match, else it is hashed; the served member is always hashed from the very
// buffer that is sent, so a write between the check and the read can never be served. Location is
// computed at read time. The index is held per process and reloaded when events.jsonl's size or
// mtime moves; the scan cache likewise.
//
// LAUNCH INDEPENDENCE (plan 2026-11-18 §12): every route reads the studio home (the primary working
// tree), never the launching checkout, so any host of one repository answers the same bytes.
import * as fs from "node:fs";
import { routeAsset } from "./art-gallery-asset-route.mjs";
import { galleryContext, listQueryOf, recordCategories } from "./art-gallery-categories.mjs";
import { itemDate } from "./art-gallery-dates.mjs";
import { deleteRoutes, itemUsages } from "./art-gallery-delete-route.mjs";
import { currentSha, modelShaOrNull, routeFile } from "./art-gallery-file-route.mjs";
import { IGNORE_FOLDER_PATH, routeIgnoreFolder } from "./art-gallery-ignore-route.mjs";
import { routeImport } from "./art-gallery-import-route.mjs";
import { itemMedia, withVideoFields } from "./art-gallery-item-media.mjs";
import { staleAll } from "./art-gallery-list-facts.mjs";
import { routeModelMeta } from "./art-gallery-model-media.mjs";
import { isModelPath } from "./art-gallery-model-policy.mjs";
import { galleryFacets, locationOf, memberFiles, queryGallery } from "./art-gallery-query.mjs";
import { refsLocated, routeRef } from "./art-gallery-ref-route.mjs";
import { notFound, reply, resolveSafe } from "./art-gallery-safe.mjs";
import { routeRescan, routeScanStop, scanForRead } from "./art-gallery-scan-routes.mjs";
import { routeSource, SOURCE_PATH } from "./art-gallery-source-route.mjs";
import { routeStar, STAR_PATH } from "./art-gallery-star-route.mjs";
import { handleStream, routeStreamTicket, STREAM_PATHS } from "./art-gallery-stream.mjs";
import {
  routeBranchPreview,
  routePreview,
  routeTargets,
  routeVersion,
} from "./art-gallery-version-routes.mjs";
import { listVersions, pendingOf, versionsView } from "./art-gallery-versions.mjs";
import { pathIdOf } from "./art-index.mjs";
import * as artIndex from "./art-index-refresh.mjs";
import { routeModelThumb } from "./art-model-thumbs.mjs";
import { loadIndex, pathKey, registryPaths } from "./art-registry.mjs";
import { locationContext } from "./art-registry-media.mjs";
import { scanState } from "./art-registry-refresh.mjs";
import { sourceOf } from "./art-source.mjs";
import { starContext } from "./art-stars.mjs";
import {
  routeViewerFetch,
  routeViewerStatus,
  VIEWER_FETCH_PATH,
  VIEWER_STATUS_PATH,
} from "./art-viewer-routes.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { API_PREFIX } from "./sprite-studio-api.mjs";
import { safeMessage, sendError, sendJson } from "./sprite-studio-api-http.mjs";
import { checkRequest } from "./sprite-studio-auth.mjs";

export { resolveSafe, SVG_CSP } from "./art-gallery-safe.mjs";
export const GALLERY_PATHS = /^gallery($|\/)/;
const MODEL_THUMB_RE = /^gallery\/model-thumb\/[^/]+\/[^/]+$/;

export { RESCAN_BUDGET_MS } from "./art-gallery-scan-routes.mjs";

const ART_ID_RE = /^[A-Za-z0-9-]{1,100}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const READ_METHODS = new Set(["GET", "HEAD"]);

const statSig = (p) => {
  try {
    const s = fs.statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "none";
  }
};

function readCache(path) {
  const m = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path, "utf8"));
    for (const [rel, f] of Object.entries(raw?.files ?? {})) m.set(pathKey(rel), f);
  } catch {}
  return m;
}

const states = new Map();
/** The per-home state every route reads (the warm-up, art-gallery-warm.mjs, reads it too). */
export function stateFor(repoRoot, cfg) {
  const paths = registryPaths(repoRoot);
  const st = states.get(repoRoot) ?? { repoRoot };
  const evSig = statSig(paths.events);
  if (!st.index || st.evSig !== evSig) {
    if (st.index) staleAll(); // the list's memoised facts revalidate (art-gallery-list-facts)
    st.index = loadIndex(repoRoot);
    st.evSig = evSig;
    st.refs = null;
    st.kids = null;
  }
  const cacheSig = statSig(paths.scanCache);
  if (!st.cache || st.cacheSig !== cacheSig) {
    if (st.cache) staleAll();
    st.cache = readCache(paths.scanCache);
    st.cacheSig = cacheSig;
  }
  st.loc = locationContext(repoRoot);
  states.set(repoRoot, st);
  // The versions view (project index, checkouts, census), built only by the routes that need it.
  const runGit = typeof cfg.runGitSync === "function" ? cfg.runGitSync : undefined;
  st.view = () => versionsView(repoRoot, runGit ? { runGit } : {});
  return st;
}

function routeList(res, method, state, url) {
  const q = listQueryOf(url.searchParams); // category (legacy params mapped), dates, tz
  const vx = q.versions === "1" ? listVersions(state.view(), state.index) : null;
  const { total, items } = queryGallery(state.index.records, galleryContext(state, vx), q);
  reply(res, method, 200, { ok: true, total, items: withVideoFields(state, items) });
}

function routeItem(res, method, state, rec) {
  let missing = false;
  let isChanged = false;
  let verifying = false; // a model whose sha is still being computed off-thread
  for (const f of memberFiles(rec)) {
    const r = resolveSafe(state.repoRoot, f.path);
    const model = !r.err && isModelPath(f.path);
    const sha = r.err
      ? null
      : model
        ? modelShaOrNull(state, f.path, r)
        : currentSha(state, f.path, r);
    if (r.err) missing = true;
    else if (model && sha === null) verifying = true;
    else if (sha !== f.sha256) isChanged = true;
  }
  if (!state.kids) {
    state.kids = new Map(); // parent artId -> [{ artId, path }], folded once per index load
    for (const r of state.index.records.values())
      for (const p of Array.isArray(r.parents) ? r.parents : [])
        state.kids.set(p, [...(state.kids.get(p) ?? []), { artId: r.artId, path: r.file?.path }]);
  }
  const location = locationOf(rec, state.loc);
  const record = { ...rec, refs: refsLocated(state, rec.refs) };
  const out = { ok: true, record, location, inBuild: location === "build" };
  const children = state.kids.get(rec.artId) ?? [];
  const first = memberFiles(rec)[0]?.path ?? rec.file?.path;
  const pathId = first ? pathIdOf(pathKey(first)) : null;
  const pending = pendingOf(state.view(), rec);
  Object.assign(out, recordCategories(state, rec, pending)); // categories, inGameDetail (G3)
  out.starred = starContext(state.repoRoot, state.index.records).has(rec);
  out.source = sourceOf(rec, state.index.records); // null = "No source recorded"
  Object.assign(out, itemDate(state, rec, state.view())); // changedAt, dateBasis (G8)
  if (!missing && !isChanged && !verifying) Object.assign(out, itemMedia(state, rec)); // video, model
  Object.assign(out, itemUsages(state.repoRoot, first)); // the drawer's "Used in" (D3)
  if (verifying) out.verifying = true;
  reply(res, method, 200, { ...out, missing, changed: isChanged, children, pathId, pending });
}

function routeFacets(res, method, state, repoRoot, scan, url) {
  const index = artIndex.refreshIndex(repoRoot, { jobs: artIndex.ensureIndexJobs() });
  const vx = listVersions(state.view(), state.index); // worktree-only items count in All
  const { offset: _o, limit: _l, ...q } = listQueryOf(url.searchParams); // counts follow filters
  const facets = galleryFacets(state.index.records, galleryContext(state, vx), q);
  facets.inProgress = index.counts.inProgress;
  // registryRev: the canonical event log's size — it moves on every registry change, even a
  // file replaced in place with every count unchanged.
  const registryRev = Number(String(state.evSig).split(":")[0]) || 0;
  const starsRev = starContext(repoRoot).rev; // the page redraws when a star moves (chat or page)
  const body = { ok: true, facets, scan: scanState(scan), registryRev, starsRev };
  return reply(res, method, 200, { ...body, index: artIndex.indexState(index) });
}

function route(req, res, cfg, method, rawPath, rest) {
  if (typeof cfg.repoRoot !== "string" || !cfg.repoRoot)
    return sendJson(res, 500, { ok: false, code: "BAD_CONFIG", error: "no repo root" });
  let url;
  try {
    url = new URL(req.url, "http://127.0.0.1");
  } catch {
    return notFound(res, method);
  }
  // Raw-path routing: a target whose raw and parsed paths disagree is never served.
  if (url.pathname !== rawPath) return notFound(res, method);
  const repoRoot = projectIdentity(cfg.repoRoot).home; // the home, whichever checkout launched
  if (method === "POST" && rest === VIEWER_FETCH_PATH)
    return routeViewerFetch(req, res, repoRoot, cfg);
  if (method === "GET" && rest === VIEWER_STATUS_PATH) return routeViewerStatus(res, repoRoot, url);
  if (method === "POST" && MODEL_THUMB_RE.test(rest)) {
    const [, , pathId, sha] = rest.split("/");
    const st = stateFor(repoRoot, cfg);
    return routeModelThumb(req, res, st.view(), st.index, pathId, sha, url);
  }
  if (method === "POST" && rest === "gallery/rescan") return routeRescan(res, repoRoot, cfg);
  if (method === "POST" && rest === "gallery/scan/stop") return routeScanStop(res, cfg);
  if (method === "POST" && rest === "gallery/import") return routeImport(req, res, cfg, repoRoot);
  if (method === "POST" && rest === IGNORE_FOLDER_PATH)
    return routeIgnoreFolder(req, res, cfg, repoRoot);
  if (method === "POST" && rest === STAR_PATH)
    return routeStar(req, res, repoRoot, stateFor(repoRoot, cfg).index.records);
  if (method === "POST" && rest === SOURCE_PATH)
    return routeSource(req, res, repoRoot, stateFor(repoRoot, cfg).index);
  const del = deleteRoutes(req, res, cfg, method, rest, repoRoot, () => stateFor(repoRoot, cfg));
  if (del) return del;
  if (!READ_METHODS.has(method)) return notFound(res, method);
  const scan = rest === "gallery/facets" ? scanForRead(cfg, repoRoot) : null;
  const state = stateFor(repoRoot, cfg);
  const segs = rest.split("/");
  if (rest === "gallery") return routeList(res, method, state, url);
  if (rest === "gallery/facets") return routeFacets(res, method, state, repoRoot, scan, url);
  if (rest === "gallery/targets") return routeTargets(res, method, state.view(), cfg.clock);
  if (segs.length === 4 && segs[1] === "version")
    return routeVersion(req, res, method, state.view(), state.index, segs[2], segs[3]);
  if (segs.length === 4 && segs[1] === "model-meta")
    return routeModelMeta(res, method, state.view(), state.index, segs[2], segs[3]);
  if (segs.length === 4 && segs[1] === "stream-ticket")
    return routeStreamTicket(res, method, state.view(), state.index, segs[2], segs[3], cfg);
  if (segs.length === 4 && segs[1] === "branch-preview")
    return routeBranchPreview(req, res, method, state.view(), state.index, segs[2], segs[3], url);
  if (segs.length === 4 && segs[1] === "preview")
    return routePreview(req, res, method, state.view(), state.index, segs[2], segs[3], url);
  if (segs[1] === "ref" && SHA_RE.test(segs[2] ?? "") && segs.length <= 4)
    return routeRef(res, method, state, segs[2], segs[3]);
  if (segs.length !== 3) return notFound(res, method);
  if (segs[1] === "asset")
    return routeAsset(res, method, state.view(), state.index, segs[2], state.loc);
  if ((segs[1] !== "item" && segs[1] !== "file") || !ART_ID_RE.test(segs[2]))
    return notFound(res, method);
  const rec = state.index.records.get(segs[2]);
  if (!rec) return notFound(res, method);
  if (segs[1] === "item") return routeItem(res, method, state, rec);
  return routeFile(req, res, method, state, rec);
}

export async function handleGalleryApi(req, res, ss) {
  const cfg = ss ?? {};
  const rawPath = (typeof req?.url === "string" ? req.url : "").split("#")[0].split("?")[0];
  if (!rawPath.startsWith(API_PREFIX)) return false;
  const rest = rawPath.slice(API_PREFIX.length);
  if (!GALLERY_PATHS.test(rest)) return false;
  // The stream route takes a ticket, never the token (a <video src> cannot send the header).
  if (STREAM_PATHS.test(rest)) {
    await handleStream(req, res, cfg, rawPath, rest, (home) => stateFor(home, cfg));
    return true;
  }
  const gate = checkRequest(req, {
    port: cfg.port,
    token: cfg.token,
    allowContentTypes: MODEL_THUMB_RE.test(rest) ? ["image/png"] : ["application/json"],
  });
  if (!gate.ok) {
    sendJson(res, gate.status, {
      ok: false,
      code: gate.code,
      error: safeMessage(gate.code, gate.error, cfg),
    });
    return true;
  }
  const method = typeof req.method === "string" ? req.method.toUpperCase() : "";
  try {
    await route(req, res, cfg, method, rawPath, rest);
  } catch (e) {
    if (!res.headersSent) sendError(res, e, cfg);
  }
  return true;
}
