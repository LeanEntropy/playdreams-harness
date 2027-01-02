// The Gallery's art-scan routes (art-gallery-api.mjs dispatches here). In a Studio host the
// background scan (art-scan-host.mjs, `cfg.artScan`) owns scanning: a user request never scans, it
// reads the scan's state, so responsiveness outranks scanning. Without a host (tests, a plain
// Companion) the shared read-time refresh runs as before.
//   scanForRead(cfg, repoRoot)   facets' scan state: the host's, else one budgeted refresh
//   routeRescan(res, repoRoot, cfg)   POST gallery/rescan: a FORCED generation (no cached hash,
//     listing or derived fact is trusted) in the host scan, which runs once the page is idle; else
//     a 2 s forced refresh in the request
//   routeScanStop(res, cfg)      POST gallery/scan/stop: Stop scanning (until Rescan)
import { resetFileShas } from "./art-file-sha.mjs";
import { staleAll } from "./art-gallery-list-facts.mjs";
import * as artIndex from "./art-index-refresh.mjs";
import { READ_BUDGET_MS, refreshArt } from "./art-registry-refresh.mjs";
import { defaultLimiter } from "./sprite-studio-api.mjs";
import { sendJson } from "./sprite-studio-api-http.mjs";

export const RESCAN_BUDGET_MS = 2000;
// The shared limiter is keyed by character id; ":" is outside ID_RE, so this key never collides.
const RESCAN_KEY = ":gallery-rescan";

export function scanForRead(cfg, repoRoot) {
  if (cfg.artScan) return { ...cfg.artScan.state(), stoppable: true }; // Stop scanning works here
  return refreshArt(repoRoot, { budgetMs: READ_BUDGET_MS });
}

function indexAfterRescan(repoRoot) {
  const budgetMs = artIndex.INDEX_RESCAN_BUDGET_MS;
  const jobs = artIndex.ensureIndexJobs();
  return artIndex.indexState(artIndex.refreshIndex(repoRoot, { budgetMs, jobs, fresh: true }));
}

export function routeRescan(res, repoRoot, cfg) {
  (cfg.limiter ?? defaultLimiter()).check(RESCAN_KEY);
  staleAll(); // the Gallery's derived facts and file hashes are re-derived too
  resetFileShas();
  if (cfg.artScan) {
    cfg.artScan.resumeScan({ force: true });
    return sendJson(res, 200, {
      ok: true,
      background: true, // the host scans once this tab is idle; the status line follows it
      added: [],
      superseded: [],
      complete: cfg.artScan.state().complete === true,
      index: indexAfterRescan(repoRoot),
    });
  }
  const out = refreshArt(repoRoot, { budgetMs: RESCAN_BUDGET_MS, force: true });
  if (out.error)
    throw Object.assign(new Error("the art registry could not be refreshed"), { code: out.error });
  sendJson(res, 200, {
    index: indexAfterRescan(repoRoot),
    ok: true,
    added: out.added.map((r) => r.artId),
    superseded: out.superseded.map(({ artId, newArtId, path }) => ({ artId, newArtId, path })),
    complete: out.complete,
  });
}

export function routeScanStop(res, cfg) {
  if (!cfg.artScan)
    return sendJson(res, 409, {
      ok: false,
      code: "NO_SCAN",
      error: "no background scan runs here",
    });
  cfg.artScan.stopScan();
  return sendJson(res, 200, { ok: true, stopped: true, scan: cfg.artScan.state() });
}
