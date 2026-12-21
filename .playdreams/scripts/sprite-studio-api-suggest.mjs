// GET suggest/<characterId>/<actionId>/<takeId> -> { order, score } — the best loop window over the
// take's clean frames. Read-only: no If-Match, no mutation, no money. The id on the wire is three
// validated segments (takeIds), never a filesystem path; frames are read by loadCleanFrames alone.

import { requestTarget } from "./art-write-root.mjs";
import { takeIds } from "./sprite-studio-api-frames.mjs";
import { sendJson } from "./sprite-studio-api-http.mjs";
import { checkoutOf } from "./sprite-studio-checkout-state.mjs";
import { loadCleanFrames, suggestLoop } from "./sprite-studio-seam.mjs";

export async function route(req, res, ctx, { method, segs }) {
  const ids = takeIds(segs, "suggest");
  if (!ids || (method !== "GET" && method !== "HEAD")) return false;
  // The tab's edit target's clean frames and rev when it names one, else main's (§9.6).
  const checkoutId = checkoutOf(ctx.root, requestTarget(req, ctx));
  const { rev, frames } = loadCleanFrames(ctx.root, { ...ids, checkoutId });
  const { order, score } = suggestLoop(frames);
  sendJson(res, 200, { ok: true, rev, order, score });
  return true;
}
