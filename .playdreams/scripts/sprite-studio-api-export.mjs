// POST sheet/<characterId>/<actionId> — build the neutral sheet. POST export/<c>/<a> — run an engine
// adapter over it. Both require If-Match. An export writes into the tab's edit target only
// (X-PD-Edit-Target, resolved by art-write-root.mjs before the handler runs; plan 2026-11-18 §9).

import { requestTarget, WriteTargetError } from "./art-write-root.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { confirmDestructive, requireConfirm } from "./sprite-studio-api-approval.mjs";
import {
  onlyFields,
  readJsonBody,
  requireEnum,
  requireObject,
  sendJson,
} from "./sprite-studio-api-http.mjs";
import { assertLive, checkoutOf } from "./sprite-studio-checkout-state.mjs";
import { exportGodot } from "./sprite-studio-export-godot.mjs";
import { exportPhaser, prototypeRoot } from "./sprite-studio-export-phaser.mjs";
import { exportUnity } from "./sprite-studio-export-unity.mjs";
import { ID_RE, StoreError } from "./sprite-studio-ids.mjs";
import { buildSheet } from "./sprite-studio-sheet.mjs";
import { recordExport, studioActor } from "./sprite-studio-take-provenance.mjs";

// Route by engine to the right adapter — no adapter's logic is duplicated here. Godot and Unity
// place under the resolved GAME root; Phaser places under a web prototype named by `dest`. Each
// adapter validates + contains its own destination before any write.
// Every written png is then registered as derived art (never throws, never fails the export), under
// `actor`: the page's human:studio-ui, or a playdreams tool call's own (actions-art-records.mjs).
// `target` is the resolved checkout (art-write-root.mjs): the game root, the files and their records
// are all in it; the studio's own root is never a fallback.
export function runExport(ctx, engine, ids, dest, ifMatchRev, actor = studioActor(), target) {
  if (!target?.root)
    throw new WriteTargetError("WORKDIR_REQUIRED", "an export needs the checkout it writes into");
  assertLive(target); // a checkout that vanished since it was resolved writes nothing (§9.6)
  const repoRoot = target.root;
  const common = { ...ids, dest, ifMatchRev, now: ctx.now, writeTarget: target };
  const gameRoot = engine === "phaser" ? null : resolveGameRoot(repoRoot);
  let out;
  if (engine === "godot") out = exportGodot(ctx.root, { ...common, gameRoot });
  else if (engine === "unity") out = exportUnity(ctx.root, { ...common, gameRoot });
  else out = exportPhaser(ctx.root, { ...common, repoRoot });
  const baseDir = gameRoot ?? prototypeRoot(repoRoot, dest);
  const { root } = ctx;
  const meta = { repoRoot, characterId: ids.characterId, engine, baseDir, files: out.files };
  recordExport(root, { ...meta, actor, checkoutId: checkoutOf(root, target) });
  return out;
}

const pair = (segs, name) =>
  segs.length === 3 && segs[0] === name && ID_RE.test(segs[1]) && ID_RE.test(segs[2])
    ? { characterId: segs[1], actionId: segs[2] }
    : null;

export async function route(req, res, ctx, { method, segs, ifMatchRev }) {
  const exportIds = pair(segs, "export");
  if (exportIds && method === "POST") {
    // Destructive (the registry's art_export: it overwrites engine files in the game dir): the page
    // key or a confirmed card, never the link token alone. The confirm covers exactly this request.
    if (!requireConfirm(res, ctx)) return true;
    const target = requestTarget(req, ctx, { required: true });
    const body = requireObject(await readJsonBody(req));
    // Exactly the fields any engine needs, nothing more: the engine and its optional destination.
    onlyFields(body, ["engine", "dest"]);
    const engine = requireEnum(body, "engine", ["godot", "unity", "phaser"]);
    // The GAME root comes from the harness project's own config, never from the request; `dest` is a
    // relative SUBPATH the adapter validates and contains before any write, so a `..`/absolute/
    // symlinked escape is refused. NO filesystem path crosses the HTTP boundary.
    if (ifMatchRev == null) throw new StoreError("BAD_FIELD", "exporting needs If-Match: <rev>");
    const opArgs = { ...exportIds, engine, dest: body.dest, rev: ifMatchRev };
    if (!(await confirmDestructive(req, res, ctx, { name: "art_export", opArgs }))) return true;
    const out = await (ctx.deps?.runExport ?? runExport)(
      ctx,
      engine,
      exportIds,
      body.dest,
      ifMatchRev,
      studioActor(),
      target,
    );
    sendJson(res, 200, { ok: true, ...out });
    return true;
  }
  const ids = pair(segs, "sheet");
  if (!ids || method !== "POST") return false;
  // Built in the tab's edit target's selection state when it names one (§9.6), else main's.
  const target = requestTarget(req, ctx);
  const body = requireObject(await readJsonBody(req));
  onlyFields(body, ["padding", "extrude", "maxColumns"]);
  sendJson(res, 200, {
    ok: true,
    ...buildSheet(ctx.root, { ...ids, options: body, ifMatchRev, now: ctx.now, target }),
  });
  return true;
}
