// Delete one asset into the trash (plan 2026-11-20 §7, §10, task D2): the request both surfaces share.
//   deleteRequest(home, target, { rel | path | pathId, sha256, confirmInBuild }, opts)
//     → { trashId, files } | throws DeleteError (STALE, NOT_IN_TARGET, BRANCH_ONLY, STORE_OWNED,
//       IN_BUILD_CONFIRM_REQUIRED with { inGame, inGameDetail, usages }, INTERRUPTED, NOT_FOUND).
//     `target` is already resolved (the tab's edit target, or the MCP workdir): the delete lands
//     there and nowhere else. A path whose index entry holds only branch versions is BRANCH_ONLY.
//   POST gallery/delete  body { pathId, sha256, confirmInBuild? }  header X-PD-Edit-Target
//     → 200 { ok, trashId, files } | 409 { ok: false, code, error, inGame?, inGameDetail?, usages? }
//     A missing header is 409 EDIT_TARGET_REQUIRED (requestTarget), never a default target.
//   refusalBody(e) → the JSON both surfaces answer for a DeleteError.
//   GET  gallery/trash        → { ok, count, bytes, totalBytes, warn, warnBytes, digest }  (D3)
//   POST gallery/trash/empty  body { confirm: true, digest }  → { ok, removed, bytes }
//     Page-only (no MCP tool reaches it; the chat's path is art_trash_empty's confirmed ask). The
//     digest is the one the panel showed: a trash that changed since is TRASH_CHANGED, nothing removed.
//   itemUsages(home, rel) → { usages } for the drawer's "Used in" (the primary checkout's index).
// Both POSTs need the PAGE KEY (X-PD-Page-Key == the host's cfg.pageKey), as Settings' writes do:
// the session token alone is a link anyone holding it can use; a tab without the key is 403
// BAD_PAGE_KEY "Open the Studio from Claude to delete". The MCP tools never reach these routes.
import {
  DeleteError,
  deleteAsset,
  emptyTrash,
  listTrash,
  planDelete,
  trashSummary,
} from "./art-delete.mjs";
import { memberFiles } from "./art-gallery-query.mjs";
import { pathOf, versionsView } from "./art-gallery-versions.mjs";
import { sidecarsOnDisk } from "./art-model-sidecars.mjs";
import { loadIndex, pathKey } from "./art-registry.mjs";
import { usageIndex, usagesOf } from "./art-usages.mjs";
import { requestTarget } from "./art-write-root.mjs";
import { PAGE_KEY_HEADER } from "./playdreams-mcp/approvals.mjs";
import { STUDIO_UI_ACTOR } from "./playdreams-mcp/art-actor.mjs";
import { readJsonBody, safeMessage, sendJson } from "./sprite-studio-api-http.mjs";
import { secretsMatch } from "./sprite-studio-auth.mjs";

const PATH_ID_RE = /^p-[0-9a-f]{24}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const KEYS = new Set(["pathId", "sha256", "confirmInBuild"]);

function viewOf(home) {
  try {
    return versionsView(home);
  } catch {
    return null;
  }
}

export function deleteRequest(home, target, sel = {}, opts = {}) {
  const view = opts.view === undefined ? viewOf(home) : opts.view;
  const registry = opts.registry ?? loadIndex(home);
  let rel = sel.rel ?? sel.path ?? null;
  if (!rel && sel.pathId && view?.byPathId) rel = pathOf(view, registry, sel.pathId)?.rel ?? null;
  if (!rel) throw new DeleteError("NOT_FOUND", "no such asset");
  const key = pathKey(rel);
  const a = view?.index?.assets?.[key];
  const versions = Array.isArray(a?.versions) ? a.versions : [];
  const branchOnly = Boolean(
    a && !a.current && versions.length && versions.every((x) => x.branchOnly),
  );
  const rec = registry?.byPath?.get(key);
  const members = rec?.file?.kind === "set" ? memberFiles(rec).map((f) => f.path) : [];
  const fsLike = opts.fsLike;
  const plan = planDelete(target, { rel, sha256: sel.sha256 }, { fsLike, branchOnly, members });
  const confirmInBuild = sel.confirmInBuild === true;
  return deleteAsset(home, target, plan, { confirmInBuild, actor: opts.actor, fsLike });
}

export function refusalBody(e, ctx = {}) {
  const out = { ok: false, code: e.code, error: safeMessage(e.code, e.message, ctx) };
  if (e.code === "IN_BUILD_CONFIRM_REQUIRED")
    Object.assign(out, {
      inGame: e.inGame === true,
      inGameDetail: e.inGameDetail ?? null,
      usages: Array.isArray(e.usages) ? e.usages : [],
    });
  if (e.trashId) out.trashId = e.trashId;
  return out;
}

function badBody(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return "a JSON object body";
  const extra = Object.keys(b).find((k) => !KEYS.has(k));
  if (extra) return `unknown field ${extra.slice(0, 40)}`;
  if (!PATH_ID_RE.test(String(b.pathId))) return "pathId";
  if (!SHA_RE.test(String(b.sha256))) return "sha256";
  if (b.confirmInBuild !== undefined && typeof b.confirmInBuild !== "boolean")
    return "confirmInBuild";
  return "";
}

/** POST gallery/delete. `state` is the gallery API's per-home state ({ view(), index }). */
export async function routeDelete(req, res, cfg, home, state) {
  const target = requestTarget(req, cfg, { required: true });
  const body = await readJsonBody(req);
  const bad = badBody(body);
  if (bad) return sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: `expected ${bad}` });
  try {
    const sel = { pathId: body.pathId, sha256: body.sha256, confirmInBuild: body.confirmInBuild };
    const opts = { view: state.view(), registry: state.index, actor: { ...STUDIO_UI_ACTOR } };
    const rel = opts.view.byPathId.get(body.pathId)?.rel ?? "";
    const leftover = rel.toLowerCase().endsWith(".gltf") ? sidecarsOnDisk(target.root, rel) : [];
    const out = deleteRequest(home, target, sel, { ...opts, fsLike: cfg.deleteFs });
    const extra = leftover.length ? { leftover } : {}; // a .gltf's sidecars stay where they are
    return sendJson(res, 200, { ok: true, trashId: out.trashId, files: out.files, ...extra });
  } catch (e) {
    if (!(e instanceof DeleteError)) throw e;
    return sendJson(res, e.status ?? 409, refusalBody(e, { root: home, token: cfg.token }));
  }
}

/** GET gallery/trash: the notice's size and the Empty trash panel's count, size and digest. */
export function routeTrash(res, home) {
  const { totalBytes, warn, warnBytes } = listTrash(home);
  return sendJson(res, 200, { ok: true, ...trashSummary(home), totalBytes, warn, warnBytes });
}

/** POST gallery/trash/empty — the page's Empty trash, after its in-page confirm. */
export async function routeTrashEmpty(req, res, home) {
  const b = await readJsonBody(req);
  if (b?.confirm !== true)
    return sendJson(res, 409, {
      ok: false,
      code: "CONFIRM_REQUIRED",
      error: "confirm Empty trash",
    });
  if (!SHA_RE.test(String(b.digest)))
    return sendJson(res, 400, {
      ok: false,
      code: "BAD_REQUEST",
      error: "expected the shown digest",
    });
  try {
    const out = emptyTrash(home, { confirm: true, expectDigest: b.digest });
    return sendJson(res, 200, { ok: true, removed: out.removed, bytes: out.bytes });
  } catch (e) {
    if (!(e instanceof DeleteError)) throw e;
    return sendJson(res, e.status ?? 409, refusalBody(e, { root: home }));
  }
}

export const PAGE_KEY_REFUSAL = "Open the Studio from Claude to delete";
/** A delete without the host's page key: 403, nothing read or removed. */
function keyRefused(req, res, cfg) {
  const want = typeof cfg.pageKey === "function" ? cfg.pageKey() : cfg.pageKey;
  if (secretsMatch(req.headers?.[PAGE_KEY_HEADER], want)) return null;
  const body = { ok: false, code: "BAD_PAGE_KEY", error: PAGE_KEY_REFUSAL };
  return Promise.resolve(sendJson(res, 403, body));
}

/** The delete and trash routes of the gallery API: a promise when `rest` is one, else null. */
export function deleteRoutes(req, res, cfg, method, rest, home, stateOf) {
  const write = method === "POST" && (rest === "gallery/delete" || rest === "gallery/trash/empty");
  const refused = write ? keyRefused(req, res, cfg) : null;
  if (refused) return refused;
  if (method === "POST" && rest === "gallery/delete")
    return routeDelete(req, res, cfg, home, stateOf());
  if (method === "POST" && rest === "gallery/trash/empty") return routeTrashEmpty(req, res, home);
  if ((method === "GET" || method === "HEAD") && rest === "gallery/trash")
    return Promise.resolve(routeTrash(res, home));
  return null;
}

const USAGE_BUDGET_MS = 150;
/** The drawer's "Used in": { usages } from the primary checkout's index, {} when it cannot say. */
export function itemUsages(home, rel) {
  if (typeof rel !== "string" || !rel) return {};
  try {
    const deadline = Date.now() + USAGE_BUDGET_MS;
    const index = usageIndex(home, { id: "w-main", root: home }, { deadline });
    return { usages: usagesOf(index, home, rel) };
  } catch {
    return {};
  }
}
