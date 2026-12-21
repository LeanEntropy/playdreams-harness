// POST gallery/source { artId, kind, parent?, note? } — the Gallery drawer's "Set source", and the
// same request art_set_source (chat) sends. One `enriched` event in the home's registry with
// provenance "user-set" (art-source.mjs); no file changes, no spend, so no page key.
//   -> { ok, artId, path, source }  |  400 BAD_ARGS  |  404 NOT_FOUND / PARENT_NOT_FOUND  |  409 AMBIGUOUS
import { setSource } from "./art-source.mjs";
import { STUDIO_UI_ACTOR } from "./playdreams-mcp/art-actor.mjs";
import { readJsonBody, sendJson } from "./sprite-studio-api-http.mjs";

export const SOURCE_PATH = "gallery/source";
const label = (a) => (a?.name ? `${a.type}:${a.name}` : String(a?.type ?? "unknown"));

/** The one source request both callers make; `actor` names who set it. */
export function sourceRequest(home, args, { index, actor } = {}) {
  const { artId, path, kind, parent, note } = args ?? {};
  const input = { artId, path, kind, parent, note, by: label(actor ?? STUDIO_UI_ACTOR) };
  return { ok: true, ...setSource(home, input, index ? { index } : {}) };
}

export async function routeSource(req, res, home, index) {
  const body = await readJsonBody(req);
  try {
    return sendJson(res, 200, sourceRequest(home, body, { index }));
  } catch (e) {
    if (!e?.status) throw e;
    return sendJson(res, e.status, { ok: false, code: e.code, error: e.message });
  }
}
