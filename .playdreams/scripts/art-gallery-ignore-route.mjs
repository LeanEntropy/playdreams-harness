// POST gallery/ignore-folder { folder } (spec 2026-11-21 §5): the Gallery drawer's "Ignore this
// folder" adds the item's folder to Art Studio's Ignored folders (art-ignored-folders.mjs). Needs the
// PAGE KEY, as Settings' writes and the Gallery's delete do. The next scan pass skips the folder and
// the next Gallery read hides it (both re-read the policy); nothing is deleted or moved.
//   -> { ok, folders, added }  |  400 BAD_FOLDER  |  403 BAD_PAGE_KEY
import { setIgnoredFolders } from "./art-ignored-folders.mjs";
import { PAGE_KEY_HEADER } from "./playdreams-mcp/approvals.mjs";
import { readJsonBody, sendJson } from "./sprite-studio-api-http.mjs";
import { secretsMatch } from "./sprite-studio-auth.mjs";

export const IGNORE_FOLDER_PATH = "gallery/ignore-folder";

export async function routeIgnoreFolder(req, res, cfg, home) {
  const want = typeof cfg.pageKey === "function" ? cfg.pageKey() : cfg.pageKey;
  if (!secretsMatch(req.headers?.[PAGE_KEY_HEADER], want))
    return sendJson(res, 403, {
      ok: false,
      code: "BAD_PAGE_KEY",
      error: "Open the Studio from Claude to change Ignored folders",
    });
  const body = await readJsonBody(req);
  if (typeof body?.folder !== "string")
    return sendJson(res, 400, { ok: false, code: "BAD_ARGS", error: "send { folder }" });
  try {
    const out = setIgnoredFolders(home, { add: [body.folder] });
    return sendJson(res, 200, { ok: true, folders: out.folders, added: out.added });
  } catch (e) {
    if (!e?.status) throw e;
    return sendJson(res, e.status, { ok: false, code: e.code, error: e.message });
  }
}
