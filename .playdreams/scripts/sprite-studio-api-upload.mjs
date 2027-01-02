// POST upload/<characterId>/<actionId> streams a video to a server-chosen staging file and queues
// its import; GET upload/<uploadId> reports progress. The one picker route whose body is not JSON.
import { requestTarget } from "./art-write-root.mjs";
import { sendJson } from "./sprite-studio-api-http.mjs";
import { checkoutOf } from "./sprite-studio-checkout-state.mjs";
import {
  CLIP_TYPES,
  clipKindFor,
  clipLimitsFromEnv,
  sniffClip,
} from "./sprite-studio-clip-limits.mjs";
import { ID_RE, StoreError } from "./sprite-studio-ids.mjs";
import { enqueueImport, readUploadStatus } from "./sprite-studio-import-queue.mjs";
import { rateLimiter } from "./sprite-studio-upload-limits.mjs";
import { receiveUpload } from "./sprite-studio-upload-receive.mjs";

export const UPLOAD_ROUTE = /^upload\/[^/]+\/[^/]+$/;
export const UPLOAD_TYPES = CLIP_TYPES;
let limiter = null;

export async function route(req, res, ctx, { method, segs }) {
  if (segs[0] !== "upload") return false;
  if (segs.length === 2 && (method === "GET" || method === "HEAD")) {
    const status = readUploadStatus(ctx.root, segs[1]);
    if (!status) throw new StoreError("NOT_FOUND", "no such upload");
    sendJson(res, 200, { ok: true, ...status });
    return true;
  }
  if (segs.length !== 3 || method !== "POST") return false;
  const [, characterId, actionId] = segs;
  if (!ID_RE.test(characterId) || !ID_RE.test(actionId)) return false;
  const target = requestTarget(req, ctx); // before the bytes: a vanished checkout is refused first
  const limits = clipLimitsFromEnv(process.env);
  if (!limiter) limiter = rateLimiter(limits);
  const { tmpPath } = await receiveUpload(req, {
    root: ctx.root,
    limits,
    limiter,
    characterId,
    acceptType: clipKindFor,
    sniff: sniffClip,
    typeError: "a clip must be video/mp4, video/quicktime or video/webm",
  });
  const kind = clipKindFor(req.headers["content-type"]);
  const { uploadId } = enqueueImport(
    ctx,
    // The tab's linked checkout (if any) auto-selects the new take, never main (§9.6).
    { characterId, actionId, stagedPath: tmpPath, kind, target: checkoutOf(ctx.root, target) },
    ctx.importDeps,
  );
  sendJson(res, 202, { ok: true, uploadId });
  return true;
}
