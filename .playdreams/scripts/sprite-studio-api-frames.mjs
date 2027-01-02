// GET frames/<characterId>/<actionId>/<takeId> — a take's clean frames, its selection, matte verdict
// and sheet. POST frames/<c>/<a>/<t>/approve — record the matte verdict for the clean frames.
import { requestTarget } from "./art-write-root.mjs";
import { onlyFields, readJsonBody, requireObject, sendJson } from "./sprite-studio-api-http.mjs";
import { checkoutOf, viewFor } from "./sprite-studio-checkout-state.mjs";
import { ID_RE } from "./sprite-studio-ids.mjs";
import { approveClean, matteReportFor, matteReviewOf } from "./sprite-studio-matte.mjs";
import { sheetUrl } from "./sprite-studio-media.mjs";
import { isTakeId } from "./sprite-studio-paths.mjs";
import { recleanTake } from "./sprite-studio-reclean.mjs";
import { readSelection } from "./sprite-studio-selection.mjs";
import { readSheet } from "./sprite-studio-sheet.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { findAction, takeFrames } from "./sprite-studio-takes.mjs";

export function takeIds(segs, name, length = 4) {
  if (segs.length !== length || segs[0] !== name) return null;
  const [, characterId, actionId, takeId] = segs;
  if (!ID_RE.test(characterId) || !ID_RE.test(actionId) || !isTakeId(takeId)) return null;
  return { characterId, actionId, takeId };
}

// The take as the tab's edit target sees it when it names one, else as main does (§9.6): its
// selected take, selection, matte verdict, sheet and If-Match rev are that checkout's.
export async function view(ctx, ids, target) {
  const checkoutId = checkoutOf(ctx.root, target);
  const doc = viewFor(ctx.root, readCharacter(ctx.root, ids.characterId), checkoutId);
  const sheet = readSheet(ctx.root, { ...ids, spriteSet: doc });
  return {
    ok: true,
    ...takeFrames(ctx.root, { ...ids, checkoutId }),
    selection: readSelection(ctx.root, { ...ids, spriteSet: doc }),
    matte: matteReviewOf(findAction(doc, ids.actionId)),
    sheet: sheet && {
      meta: sheet.meta,
      stale: sheet.stale,
      imageUrl: `${sheetUrl({ ...ids, checkoutId: checkoutId ?? undefined })}?v=${sheet.meta.page.sha256.slice(0, 12)}`,
    },
  };
}

export async function route(req, res, ctx, { method, segs, ifMatchRev }) {
  if (segs.length === 5 && segs[4] === "approve" && method === "POST") {
    const ids = takeIds(segs.slice(0, 4), "frames");
    if (!ids) return false;
    // §5.10: the review records one of three verdicts (keyed-accepted | keyed-adjusted | opaque).
    // Optional — an empty body records the M1 keyed-accepted.
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["verdict"]);
    sendJson(res, 200, {
      ok: true,
      ...approveClean(ctx.root, {
        ...ids,
        verdict: body.verdict,
        ifMatchRev,
        now: ctx.now,
        target: requestTarget(req, ctx),
      }),
    });
    return true;
  }
  // POST frames/<c>/<a>/<t>/reclean {r,g,b,tolerance} — re-key the take's kept raw frames to a new
  // clean set (If-Match). No filesystem path crosses the wire; the key is validated at the boundary
  // (onlyFields refuses extras, recleanTake refuses a bad channel/tolerance with BAD_FIELD).
  if (segs.length === 5 && segs[4] === "reclean" && method === "POST") {
    const ids = takeIds(segs.slice(0, 4), "frames");
    if (!ids) return false;
    const body = requireObject(await readJsonBody(req));
    onlyFields(body, ["r", "g", "b", "tolerance", "maxdim", "matte"]);
    // `key` reads only r/g/b/tolerance off the body; `maxdim` is the optional output cap, `matte` the
    // optional §5.10 soft-matte setting — both validated at the boundary by recleanTake (BAD_FIELD).
    // Passing `matte` moves the clean recipe hash further, so a prior approval/selection/sheet go stale.
    // No filesystem path crosses the wire.
    const out = recleanTake(ctx.root, {
      ...ids,
      key: { r: body.r, g: body.g, b: body.b, tolerance: body.tolerance },
      maxdim: body.maxdim,
      matte: body.matte,
      ifMatchRev,
      now: ctx.now,
      target: requestTarget(req, ctx),
    });
    sendJson(res, 200, { ok: true, rev: out.rev, cleanCount: out.cleanCount });
    return true;
  }
  // GET frames/<c>/<a>/<t>/matte-report — the §5.10 review report (worst frames first + component
  // disappearances) for the take's current clean frames. Read-only, so no If-Match.
  if (segs.length === 5 && segs[4] === "matte-report" && (method === "GET" || method === "HEAD")) {
    const ids = takeIds(segs.slice(0, 4), "frames");
    if (!ids) return false;
    const checkoutId = checkoutOf(ctx.root, requestTarget(req, ctx));
    sendJson(res, 200, { ok: true, report: matteReportFor(ctx.root, { ...ids, checkoutId }) });
    return true;
  }
  const ids = takeIds(segs, "frames");
  if (!ids || (method !== "GET" && method !== "HEAD")) return false;
  sendJson(res, 200, await view(ctx, ids, requestTarget(req, ctx)));
  return true;
}
