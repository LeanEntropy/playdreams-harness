// PUT selection/<characterId>/<actionId> — save the play order. If-Match is required.
import { requestTarget } from "./art-write-root.mjs";
import { onlyFields, readJsonBody, requireObject, sendJson } from "./sprite-studio-api-http.mjs";
import { ID_RE, StoreError } from "./sprite-studio-ids.mjs";
import { isTakeId } from "./sprite-studio-paths.mjs";
import { saveSelection } from "./sprite-studio-selection.mjs";

export async function route(req, res, ctx, { method, segs, ifMatchRev }) {
  if (segs.length !== 3 || segs[0] !== "selection" || method !== "PUT") return false;
  const [, characterId, actionId] = segs;
  if (!ID_RE.test(characterId) || !ID_RE.test(actionId)) return false;
  const body = requireObject(await readJsonBody(req));
  onlyFields(body, ["takeId", "frames", "fps", "pingpong", "stride", "events", "durationsMs"]);
  if (!isTakeId(body.takeId))
    throw new StoreError("BAD_FIELD", "takeId must be a canonical t-NNN id");
  const out = saveSelection(ctx.root, {
    target: requestTarget(req, ctx), // the tab's edit target's selection when it names one (§9.6)
    characterId,
    actionId,
    takeId: body.takeId,
    frames: body.frames,
    fps: body.fps,
    pingpong: body.pingpong,
    stride: body.stride,
    events: body.events,
    durationsMs: body.durationsMs,
    ifMatchRev,
    now: ctx.now,
  });
  sendJson(res, 200, { ok: true, rev: out.rev, selection: out.selection });
  return true;
}
