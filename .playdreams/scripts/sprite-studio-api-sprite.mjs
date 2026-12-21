// The sprite workspace routes (plan 2026-11-20 §10, S6), behind the picker's checkRequest (token,
// exact Host; POSTs also Origin + JSON). Writes land in the tab's edit target only
// (X-PD-Edit-Target; 409 EDIT_TARGET_REQUIRED without one). Reads use the header, else a
// `checkout=<id>` query (a GET from the page carries no header), else the project's main checkout.
//
//   GET  sprite?path=<jsonRel>|id=<artId|sprite:id>[&reload=1]  -> { doc, missing, characterId,
//        jsonRel, role, state, changed, storeDiffers, missingSources, media }
//   GET  sprite/list                       -> { sprites: [{ id, path, displayName, states, thumbFrame }] }
//   GET  sprite/file?path=&frame=<f-id>|sheet=1   -> image/png
//   POST sprite/save   { characterId }  If-Match: <rev>     -> { path, rev, changed }
//   POST sprite/add-state { characterId, clipId, name?, inSec?, outSec?, sampledFps? } -> 202
//        { actionId, state, uploadId } (the clip's frames extract in the import queue)
//   GET  sprite/state-status?characterId=&actionId=   -> the extraction's { state, raw, clean, total }
//   POST sprite/state/finish { characterId, actionId } -> in/out selected, record saved { path, rev }
//   POST sprite/state-from-clip { clipId, characterId?, name?, inSec?, outSec?, sampledFps? } -> 202
//        { characterId, actionId, state, uploadId, jsonRel } at the clip's native fps (S8); no
//        character makes a new sprite; 409 CLIP_TOO_LONG { sampling } past 1024 frames
//   POST sprite/resample { characterId, actionId, fps }  If-Match: <record rev> -> 202 { uploadId };
//        sprite/state/finish then remaps the selection by time and reports what did not map
//   POST sprite/adopt  { id, hints?, sourceClip?, spriteId?, displayName?, kind? } -> { path, rev }
import { requestTarget, resolveWriteTarget } from "./art-write-root.mjs";
import { resampleState } from "./sprite-record-clip-resample.mjs";
import {
  addClipState,
  clipStateStatus,
  finishClipState,
  stateFromClip,
} from "./sprite-record-clip-state.mjs";
import {
  adoptFromPick,
  listRecords,
  openSprite,
  saveFromStore,
  spriteFile,
} from "./sprite-record-workspace.mjs";
import { onlyFields, readJsonBody, requireObject, sendJson } from "./sprite-studio-api-http.mjs";
import { SECURITY_HEADERS } from "./sprite-studio-auth.mjs";
import { assertId, StoreError } from "./sprite-studio-ids.mjs";

const reads = (m) => m === "GET" || m === "HEAD";
const query = (req) =>
  new URLSearchParams(
    String(req.url ?? "")
      .split("#")[0]
      .split("?")[1] ?? "",
  );

/** A read's checkout: the header, else `checkout=<id>`, else null (main). Resolved, never trusted. */
export function readTarget(req, ctx, q) {
  const header = requestTarget(req, ctx);
  if (header) return header;
  const id = q.get("checkout");
  if (!id || !ctx.repoRoot) return null;
  ctx.checkoutCache ??= new Map();
  const opts = { cache: ctx.checkoutCache, ...(ctx.writeRootOpts ?? {}) };
  return resolveWriteTarget(ctx.repoRoot, { editTarget: id }, opts);
}

export async function route(req, res, ctx, { method, segs, ifMatchRev }) {
  if (segs[0] !== "sprite") return false;
  const op = segs.slice(1).join("/");
  if (reads(method)) {
    const q = query(req);
    if (op === "") {
      const target = readTarget(req, ctx, q);
      const sel = { path: q.get("path") ?? undefined, id: q.get("id") ?? undefined };
      sendJson(res, 200, {
        ok: true,
        ...openSprite(ctx, sel, { target, reload: q.get("reload") === "1" }),
      });
      return true;
    }
    if (op === "state-status") {
      const ids = {
        characterId: assertId(q.get("characterId"), "characterId"),
        actionId: assertId(q.get("actionId"), "actionId"),
      };
      sendJson(res, 200, { ok: true, ...clipStateStatus(ctx, ids) });
      return true;
    }
    if (op === "list") {
      sendJson(res, 200, { ok: true, sprites: listRecords(ctx, readTarget(req, ctx, q)) });
      return true;
    }
    if (op === "file") {
      const sel = {
        path: q.get("path") ?? "",
        frame: q.get("frame") ?? undefined,
        sheet: q.get("sheet") === "1",
      };
      const png = spriteFile(ctx, sel, readTarget(req, ctx, q));
      res.writeHead(200, { "Content-Type": "image/png", ...SECURITY_HEADERS });
      res.end(method === "HEAD" ? undefined : png);
      return true;
    }
    return false;
  }
  if (method !== "POST") return false;
  if (op === "save") {
    const target = requestTarget(req, ctx, { required: true });
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["characterId", "ifMatchRev"]);
    const rev = ifMatchRev ?? body.ifMatchRev;
    sendJson(res, 200, {
      ok: true,
      ...saveFromStore(ctx, { characterId: body.characterId, ifMatchRev: rev }, target),
    });
    return true;
  }
  if (op === "add-state") {
    const target = requestTarget(req, ctx, { required: true });
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["characterId", "clipId", "name", "inSec", "outSec", "sampledFps"]);
    if (!body.characterId) throw new StoreError("BAD_FIELD", "name the sprite (characterId)");
    sendJson(res, 202, { ok: true, ...addClipState(ctx, body, { target }) });
    return true;
  }
  if (op === "state-from-clip") {
    const target = requestTarget(req, ctx, { required: true });
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["characterId", "clipId", "name", "inSec", "outSec", "sampledFps"]);
    try {
      sendJson(res, 202, { ok: true, ...stateFromClip(ctx, body, { target }) });
    } catch (e) {
      if (e?.code !== "CLIP_TOO_LONG") throw e;
      sendJson(res, 409, { ok: false, code: e.code, error: e.message, sampling: e.detail });
    }
    return true;
  }
  if (op === "resample") {
    const target = requestTarget(req, ctx, { required: true });
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["characterId", "actionId", "fps"]);
    sendJson(res, 202, { ok: true, ...resampleState(ctx, { ...body, ifMatchRev }, target) });
    return true;
  }
  if (op === "state/finish") {
    const target = requestTarget(req, ctx, { required: true });
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["characterId", "actionId"]);
    sendJson(res, 200, { ok: true, ...finishClipState(ctx, body, target) });
    return true;
  }
  if (op === "adopt") {
    const target = requestTarget(req, ctx, { required: true });
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["id", "hints", "sourceClip", "spriteId", "displayName", "kind"]);
    sendJson(res, 200, { ok: true, ...adoptFromPick(ctx, body, target) });
    return true;
  }
  return false;
}
