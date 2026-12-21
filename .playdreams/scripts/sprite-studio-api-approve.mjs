// POST takes/<characterId>/<actionId>/<takeId>/approve — make this take the action's SELECTED take.
// If-Match is required; the store's recordClean transaction re-points selectedTake + artifacts.clean at
// this take's own clean set, which restales the selection, the matte verdict, the sheet and every export
// by hash (re-approving a prior take restores them, because the hash returns). No money path is touched.
import { requestTarget } from "./art-write-root.mjs";
import { onlyFields, readJsonBody, requireObject, sendJson } from "./sprite-studio-api-http.mjs";
import { ID_RE } from "./sprite-studio-ids.mjs";
import { isTakeId } from "./sprite-studio-paths.mjs";
import { approveTake } from "./sprite-studio-takes.mjs";

export async function route(req, res, ctx, { method, segs, ifMatchRev }) {
  if (segs.length !== 5 || segs[0] !== "takes" || segs[4] !== "approve" || method !== "POST")
    return false;
  const [, characterId, actionId, takeId] = segs;
  if (!ID_RE.test(characterId) || !ID_RE.test(actionId) || !isTakeId(takeId)) return false;
  // Approval carries only the ids + If-Match; a body with any field is a client working from a
  // contract this route does not implement, so it is refused rather than ignored.
  onlyFields(requireObject(await readJsonBody(req)), []);
  // The tab's edit target's selection moves when it names one (§9.6), else main's.
  const target = requestTarget(req, ctx);
  const out = approveTake(ctx.root, characterId, actionId, takeId, {
    ifMatchRev,
    now: ctx.now,
    target,
  });
  sendJson(res, 200, { ok: true, rev: out.rev, clean: out.clean });
  return true;
}
