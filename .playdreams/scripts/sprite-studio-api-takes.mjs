// GET takes — every action whose current take has clean frames.
import { requestTarget } from "./art-write-root.mjs";
import { sendJson } from "./sprite-studio-api-http.mjs";
import { checkoutOf } from "./sprite-studio-checkout-state.mjs";
import { listTakes } from "./sprite-studio-takes.mjs";

export async function route(req, res, ctx, { method, segs }) {
  if (segs.length !== 1 || segs[0] !== "takes" || (method !== "GET" && method !== "HEAD"))
    return false;
  // The tab's edit target's selection state when it names one, else main's (§9.6).
  const checkoutId = checkoutOf(ctx.root, requestTarget(req, ctx));
  sendJson(res, 200, { ok: true, takes: listTakes(ctx.root, { checkoutId }) });
  return true;
}
