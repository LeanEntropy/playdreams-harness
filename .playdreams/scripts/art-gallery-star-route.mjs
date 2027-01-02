// POST gallery/star { artId, starred } — the Gallery's star toggle, and the same request art_star
// (chat) sends. No page key: starring changes no file and no spend, so the agent may do it too.
// One small locked write to the home's stars file (art-stars.mjs); no scan, no index refresh.
//   -> { ok, artId, starred, rev, count }  |  400 BAD_ARGS  |  404 NOT_FOUND
import { setStar } from "./art-stars.mjs";
import { readJsonBody, sendJson } from "./sprite-studio-api-http.mjs";

export const STAR_PATH = "gallery/star";

/** The one star request both callers make. `records`: the registry's folded records. */
export function starRequest(home, { artId, starred }, { records, now } = {}) {
  return { ok: true, ...setStar(home, artId, starred, { records, now }) };
}

export async function routeStar(req, res, home, records) {
  const body = await readJsonBody(req);
  try {
    return sendJson(res, 200, starRequest(home, body ?? {}, { records }));
  } catch (e) {
    if (!e?.status) throw e;
    return sendJson(res, e.status, { ok: false, code: e.code, error: e.message });
  }
}
