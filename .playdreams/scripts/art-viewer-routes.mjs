// The 3D viewer runtime's two routes (plan 2026-12-09 §4.1a), behind the gallery's token gate.
//   GET  gallery/viewer/status?groups=a,b -> { ok, state, done, total, reason?, groups, version }
//   POST gallery/viewer/fetch { groups }  -> the same, after starting the background download.
// Neither waits on a download. POST viewer/fetch is a parity exemption: chat reaches it by opening
// a model (studio_select), which makes the page ask for the runtime.
import { readJsonBody, sendJson } from "./sprite-studio-api-http.mjs";
import {
  BASE_GROUPS,
  GROUP_NAMES,
  INVENTORY,
  requestViewer,
  viewerStatus,
} from "./viewer-runtime.mjs";

export const VIEWER_STATUS_PATH = "gallery/viewer/status";
export const VIEWER_FETCH_PATH = "gallery/viewer/fetch";

const groupsOf = (list) => {
  const g = (Array.isArray(list) ? list : []).filter((x) => GROUP_NAMES.includes(x));
  return g.length ? [...new Set([...BASE_GROUPS, ...g])] : [...BASE_GROUPS];
};
const body = (s) => ({ ok: true, ...s, version: INVENTORY.version });

export function routeViewerStatus(res, home, url) {
  const groups = groupsOf(String(url.searchParams.get("groups") ?? "").split(","));
  return sendJson(res, 200, body(viewerStatus(home, groups)));
}

export async function routeViewerFetch(req, res, home, cfg) {
  const b = await readJsonBody(req);
  const groups = groupsOf(b?.groups);
  const opts = typeof cfg?.viewerFetch === "function" ? { fetchImpl: cfg.viewerFetch } : {};
  return sendJson(res, 200, body(requestViewer(home, groups, opts)));
}
