// "Open from gallery" on the Sprites page (sprite-studio-open.mjs, sprite-studio-open-sheet.mjs).
// Every route runs behind the picker's checkRequest (token, exact Host; POSTs also Origin + JSON).
// The page sends ids only; nothing a request says becomes a path.
//
//   GET  open/catalog?accept=clip|sheet|image|all&where=<location>&text=   -> { total, items, scan }
//        (&rescan=1 drops the cached grid scan; each sheet carries its detected `grid` label)
//   GET  open/detect?id=<id>  -> the load form's pre-filled values: grid / clip timing + provenance
//   GET  open/mode?id=<artId|i-NNN|seq:artId|sprite:id> -> { mode: sprite | adopt | clip | sheet |
//        start } plus, for sprite, jsonRel / role / state / changed; for adopt, path + untrusted.hints
//   GET  open/frame?id=&index=&columns=&rows=&frames=    -> one frame as PNG (the editor tiles)
//   POST open/clip/<characterId>/<actionId> { id, fps? }   -> 202 { uploadId } (poll upload/<id>)
//   POST open/sheet       { id, columns?, rows?, frames? }  -> the frames to keep or drop
//   POST open/sheet/save  { id, keep, columns?, rows?, frames?, fps? } -> the NEW sheet, written
//        into the tab's edit target only (X-PD-Edit-Target; 409 EDIT_TARGET_REQUIRED without one)
//   POST open/image       { id }                            -> a start/end frame, resolved
import { ensureIndexJobs, refreshIndex } from "./art-index-refresh.mjs";
import { refreshArt, scanState } from "./art-registry-refresh.mjs";
import { requestTarget } from "./art-write-root.mjs";
import { onlyFields, readJsonBody, requireObject, sendJson } from "./sprite-studio-api-http.mjs";
import { SECURITY_HEADERS } from "./sprite-studio-auth.mjs";
import { checkoutOf } from "./sprite-studio-checkout-state.mjs";
import { clearGridCache } from "./sprite-studio-grid-detect.mjs";
import { assertId, StoreError } from "./sprite-studio-ids.mjs";
import { enqueueImport } from "./sprite-studio-import-queue.mjs";
import { pickCatalog, resolvePick, spritesOpen } from "./sprite-studio-open.mjs";
import { detectFor, withGrids } from "./sprite-studio-open-detect.mjs";
import { frameBytes, inspectSheet, saveSheetEdit } from "./sprite-studio-open-sheet.mjs";

const reads = (m) => m === "GET" || m === "HEAD";
const KIND_OF_EXT = { ".mp4": "mp4", ".mov": "mp4", ".webm": "webm" };

function fpsOf(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 120)
    throw new StoreError("BAD_FIELD", "fps must be above 0 and at most 120");
  return n;
}

/**
 * Open a gallery clip as a new take: resolved and contained, then queued exactly like an upload
 * (the same importer: extraction, keying, clean frames) but read IN PLACE — no staging copy — and
 * never removed. The take records `lineage: { from: "gallery", artId, path, sha256 }`.
 */
export function openClip(
  ctx,
  sel,
  { characterId, actionId, fps } = {},
  { enqueue = enqueueImport, target } = {},
) {
  const c = assertId(characterId, "characterId");
  const a = assertId(actionId, "actionId");
  const rate = fpsOf(fps);
  const pick = resolvePick(ctx, sel, "clip");
  const ext = pick.rel.slice(pick.rel.lastIndexOf(".")).toLowerCase();
  const { uploadId } = enqueue(
    ctx,
    {
      characterId: c,
      actionId: a,
      sourcePath: pick.abs,
      kind: KIND_OF_EXT[ext],
      lineage: { from: "gallery", artId: pick.artId, path: pick.rel },
      ...(rate ? { fps: rate } : {}),
      // The call's linked checkout (if any) auto-selects the new take, never main (§9.6).
      target: checkoutOf(ctx.root, target),
    },
    ctx.importDeps,
  );
  return {
    uploadId,
    characterId: c,
    actionId: a,
    source: { artId: pick.artId, path: pick.rel, sha256: pick.sha256 },
  };
}

/** A start/end frame pick: { id, kind, artId?, imageId?, path, sha256 } (no bytes moved). */
export function resolveFramePick(ctx, sel) {
  const p = resolvePick(ctx, sel, "image");
  return {
    id: p.imageId ?? p.artId,
    kind: p.kind,
    artId: p.artId ?? null,
    imageId: p.imageId ?? null,
    path: p.rel,
    sha256: p.sha256,
  };
}

const query = (req) =>
  new URLSearchParams(
    String(req.url ?? "")
      .split("#")[0]
      .split("?")[1] ?? "",
  );

export async function route(req, res, ctx, { method, segs }) {
  if (segs[0] !== "open") return false;
  const op = segs.slice(1).join("/");
  if (reads(method) && op === "catalog") {
    const q = query(req);
    if (q.get("rescan") === "1") clearGridCache(ctx.repoRoot); // the picker's Rescan
    // The registry's shared read-time refresh (art-registry-refresh.mjs) runs before the catalog.
    // In a Studio host the background scan owns scanning (art-scan-host.mjs): read its state.
    const scan = ctx.artScan
      ? ctx.artScan.state()
      : ctx.repoRoot
        ? scanState(refreshArt(ctx.repoRoot))
        : null;
    if (ctx.repoRoot) refreshIndex(ctx.repoRoot, { jobs: ensureIndexJobs() }); // the project index
    const out = pickCatalog(ctx, {
      accept: q.get("accept") ?? "all",
      where: q.get("where") ?? "",
      text: q.get("text") ?? "",
    });
    const items = withGrids(ctx, out.items);
    sendJson(res, 200, { ok: true, total: out.total, items, ...(scan ? { scan } : {}) });
    return true;
  }
  if (reads(method) && op === "detect") {
    const detect = ctx.deps?.detectFor ?? detectFor;
    sendJson(res, 200, { ok: true, ...detect(ctx, query(req).get("id") ?? "") });
    return true;
  }
  if (reads(method) && op === "mode") {
    sendJson(res, 200, { ok: true, ...spritesOpen(ctx, { id: query(req).get("id") ?? "" }) });
    return true;
  }
  if (reads(method) && op === "frame") {
    const q = query(req);
    const grid = {
      columns: q.get("columns") ?? undefined,
      rows: q.get("rows") ?? undefined,
      frames: q.get("frames") ?? undefined,
    };
    const png = frameBytes(ctx, { id: q.get("id") ?? "" }, grid, Number(q.get("index")));
    res.writeHead(200, { "Content-Type": "image/png", ...SECURITY_HEADERS });
    res.end(method === "HEAD" ? undefined : png);
    return true;
  }
  if (method !== "POST") return false;
  if (segs.length === 4 && segs[1] === "clip") {
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["id", "fps"]);
    sendJson(res, 202, {
      ok: true,
      ...openClip(
        ctx,
        { id: body.id },
        { characterId: segs[2], actionId: segs[3], fps: body.fps },
        { target: requestTarget(req, ctx) },
      ),
    });
    return true;
  }
  if (op === "sheet") {
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["id", "columns", "rows", "frames"]);
    sendJson(res, 200, { ok: true, ...inspectSheet(ctx, { id: body.id }, body) });
    return true;
  }
  if (op === "sheet/save") {
    const target = requestTarget(req, ctx, { required: true });
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["id", "keep", "columns", "rows", "frames", "fps"]);
    sendJson(res, 200, { ok: true, ...saveSheetEdit(ctx, { id: body.id }, body, target) });
    return true;
  }
  if (op === "image") {
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["id"]);
    sendJson(res, 200, { ok: true, ...resolveFramePick(ctx, { id: body.id }) });
    return true;
  }
  return false;
}
