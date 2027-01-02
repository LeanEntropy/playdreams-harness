// Store -> sprite record (plan 2026-11-20 §6.3, S2). The store stays the per-machine workshop; this
// reads one character as a checkout sees it and builds the committed record: one state per action
// with a selection, one entry per selection position with its duration (a selection saved without
// durationsMs turns each run of equal frames into one entry of round(run × 1000 / fps) ms), the
// source clip and its provenance. What the store cannot hold (identity reference, exports, lineage,
// a pivot finer than a pixel) comes from `prior`, the record on disk, so a load then a save with no
// edit is byte-identical. The reverse direction (record -> store) is sprite-record-load.mjs.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { sha256File } from "./footage-sweep.mjs";
import { bundlePaths } from "./sprite-record-io.mjs";
import { storeName } from "./sprite-record-load.mjs";
import { frameIdOf, MAX_DURATION_MS, validateSprite } from "./sprite-record-schema.mjs";
import { viewFor } from "./sprite-studio-checkout-state.mjs";
import { cleanDirOf } from "./sprite-studio-clean-sets.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { frameLeaf, paths } from "./sprite-studio-paths.mjs";
import { canonicalJson } from "./sprite-studio-recipes.mjs";
import { readSelection } from "./sprite-studio-selection.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { takePrompt } from "./sprite-studio-take-provenance.mjs";
import { readTakeRecord } from "./sprite-studio-takes.mjs";

export { spriteToStore } from "./sprite-record-load.mjs";

const PING = new Set(["pingpong", "pingpong_reverse"]);
const hash = (buf) => createHash("sha256").update(buf).digest("hex");
const round3 = (n) => Math.round(n * 1000) / 1000;
const isPos = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
/** The integer store fps (1..60) a record fps maps to. */
export const storeFps = (fps) => Math.min(60, Math.max(1, Math.round(fps)));

/** Width and height off a PNG's IHDR; BAD_IMAGE when the bytes are not a PNG. */
function pngSize(buf, what) {
  const sig = "89504e470d0a1a0a";
  if (buf.length < 24 || buf.subarray(0, 8).toString("hex") !== sig)
    throw new StoreError("BAD_IMAGE", `${what} is not a PNG`);
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

/** [{ n, ms }] per record entry and the position -> entry map events follow. */
function entriesOf(sel) {
  if (Array.isArray(sel.durationsMs))
    return {
      entries: sel.frames.map((n, i) => ({ n, ms: sel.durationsMs[i] })),
      posMap: sel.frames.map((_, i) => i),
    };
  const runs = [];
  const posMap = [];
  for (const n of sel.frames) {
    const last = runs.at(-1);
    if (last && last.n === n) last.count++;
    else runs.push({ n, count: 1 });
    posMap.push(runs.length - 1);
  }
  const ms = (count) => Math.min(MAX_DURATION_MS, Math.round((count * 1000) / sel.fps));
  return { entries: runs.map((r) => ({ n: r.n, ms: ms(r.count) })), posMap };
}

/** The take's kept clip in the store: { abs, ext } or null. */
function storeClip(root, ids, rec) {
  const file = rec?.clip?.file ?? (rec?.kind === "take" && rec.request ? "clip.mp4" : null);
  if (typeof file !== "string" || !/^clip\.[a-z0-9]{1,8}$/.test(file)) return null;
  return { abs: join(paths(root).takeDir(...ids), file), ext: extname(file).slice(1) };
}

/** A generated take's provenance as the record's `generation`; null for an import. */
function generationOf(rec) {
  if (rec?.kind !== "take" || !rec.request) return null;
  const req = rec.request;
  const meta = rec.provenanceMeta ?? {};
  return {
    service: "sprite-studio",
    provider: meta.providerId ?? req.provider ?? null,
    model: meta.modelId ?? req.modelId ?? req.model ?? null,
    prompt: takePrompt(req.prompt),
    negativePrompt: req.negativePrompt ?? null,
    seed: req.seed ?? null,
    params: {
      durationSec: req.durationSec ?? null,
      resolution: req.resolution ?? null,
      aspectRatio: req.aspectRatio ?? null,
    },
    costUsd: rec.billing?.actualUsd ?? rec.estimatedUsd ?? null,
    requestId: rec.providerJobId ?? null,
    at: rec.provenance?.generatedAt ?? rec.createdAt ?? null,
    basis: "registry",
  };
}

/** Picks a source id: the clip's id in `prior` (same bytes), else the first free s<n>. */
function sourceIdFor(sha256, prior, used) {
  for (const [id, s] of Object.entries(prior?.sources ?? {}))
    if (s.sha256 === sha256 && !used.has(id)) return id;
  for (const [id, s] of used) if (s.sha256 === sha256) return id;
  for (let n = 1; ; n++) if (!used.has(`s${n}`) && !prior?.sources?.[`s${n}`]) return `s${n}`;
}

/**
 * The state's source and the record entry it names, or null. A loaded take carries both from
 * the record; a gallery clip is referenced by its project path; any other kept clip is store-held
 * and handed to saveSprite to copy into the bundle.
 */
function sourceOf(ctx, ids, rec, sel, clean) {
  const link = rec?.sprite;
  if (link?.source) {
    const prior = ctx.prior?.sources?.[link.source.ref];
    const entry = prior?.sha256 === link.sourceEntry?.sha256 ? prior : link.sourceEntry;
    if (!entry) return null;
    ctx.used.set(link.source.ref, entry);
    return { ref: link.source.ref, state: link.source };
  }
  const clip = storeClip(ctx.root, ids, rec);
  if (!clip) return null;
  const sha256 = rec.clip?.sha256 ?? rec.lineage?.sha256 ?? sha256File(clip.abs);
  const ref = sourceIdFor(sha256, ctx.prior, ctx.used);
  const gallery = rec.lineage?.from === "gallery" ? rec.lineage : null;
  const path =
    gallery?.path ?? `${ctx.bundle.sourcesDir}/${ref}-${sha256.slice(0, 12)}.${clip.ext}`;
  const sampledFps = isPos(rec.sourceFps) ? rec.sourceFps : sel.fps;
  ctx.used.set(ref, {
    kind: "video",
    path,
    sha256,
    artId: gallery?.artId ?? null,
    container: clip.ext,
    codec: null,
    width: rec.clip?.width ?? null,
    height: rec.clip?.height ?? null,
    durationSec: rec.clip?.durationSec ?? null,
    fps: isPos(rec.sourceFps) ? rec.sourceFps : null,
    frameCount: Number.isInteger(rec.rawCount) ? rec.rawCount : null,
    generation: generationOf(rec),
  });
  if (!gallery) ctx.sources.set(ref, { abs: clip.abs, sha256, ext: clip.ext });
  const lo = Math.min(...sel.frames) - 1;
  const hi = Math.max(...sel.frames) - 1;
  return {
    ref,
    sampledFps,
    state: {
      ref,
      inSec: round3(lo / sampledFps),
      outSec: round3(hi / sampledFps),
      sampledFps,
      cleanRecipeHash: clean?.takeId === sel.takeId ? clean.recipeHash : rec.cleanRecipeHash,
    },
  };
}

/** One record state from one action's selection; pool frames land in ctx.pool / ctx.frames. */
function stateOf(ctx, view, action) {
  const sel = readSelection(ctx.root, {
    characterId: view.id,
    actionId: action.id,
    spriteSet: view,
    checkoutId: ctx.checkoutId,
  });
  if (!sel) return null;
  const ids = [view.id, action.id, sel.takeId];
  const rec = readTakeRecord(ctx.root, ...ids);
  const clean = action.artifacts?.clean;
  const dir = cleanDirOf(ctx.root, ...ids, clean);
  const src = sourceOf(ctx, ids, rec, sel, clean);
  const idOf = new Map();
  const frameOf = (n) => {
    if (idOf.has(n)) return idOf.get(n);
    let bytes;
    try {
      bytes = readFileSync(join(dir, frameLeaf(n)));
    } catch {
      throw new StoreError("NOT_FOUND", `frame ${n} of ${action.id}/${sel.takeId} is missing`);
    }
    const sha256 = hash(bytes);
    const id = frameIdOf(sha256);
    if (!ctx.pool.has(id)) {
      const known = ctx.prior?.frames?.[id] ?? rec?.sprite?.pool?.[id];
      const from = src?.sampledFps
        ? { source: src.ref, index: n - 1, timeSec: round3((n - 1) / src.sampledFps) }
        : null;
      ctx.pool.set(
        id,
        known?.sha256 === sha256
          ? known
          : { file: `frames/${id}.png`, sha256, ...pngSize(bytes, id), from, trim: null },
      );
      ctx.frames.set(id, bytes);
    }
    idOf.set(n, id);
    return id;
  };
  const { entries, posMap } = entriesOf(sel);
  const st = action.spriteState ?? {};
  const direction =
    st.direction && PING.has(st.direction) === sel.pingpong
      ? st.direction
      : sel.pingpong
        ? "pingpong"
        : "forward";
  return {
    name: st.name ?? action.id,
    loop: action.kind === "loop",
    repeat: st.repeat ?? null,
    direction,
    fps: isPos(st.fps) && storeFps(st.fps) === sel.fps ? st.fps : sel.fps,
    source: src?.state ?? null,
    frames: entries.map((e) => ({ frame: frameOf(e.n), durationMs: e.ms })),
    events: sel.events.map((e) => ({ name: e.name, pos: posMap[e.pos] })),
    pivot: st.pivot ?? null,
  };
}

/** The store canvas a record's canvas + pivot load as (sprite-record-load.mjs writes the same). */
export function storeCanvasOf(doc) {
  const { width, height } = doc.canvas;
  return {
    width,
    height,
    anchorType: doc.pivot.anchorType === "center" ? "center" : "foot",
    anchorX: Math.round(doc.pivot.x * width),
    anchorY: Math.round(doc.pivot.y * height),
  };
}

function canvasOf(view, pool, prior) {
  const c = view.canvas ?? {};
  const sizes = [...pool.values()];
  const width = c.width ?? Math.max(1, ...sizes.map((f) => f.w));
  const height = c.height ?? Math.max(1, ...sizes.map((f) => f.h));
  const anchorType = c.anchorType === "center" ? "center" : "foot";
  const pivot = {
    x: c.anchorX != null ? c.anchorX / width : 0.5,
    y: c.anchorY != null ? c.anchorY / height : anchorType === "foot" ? 1 : 0.5,
    anchorType,
  };
  const mine = { width, height, anchorType, anchorX: c.anchorX, anchorY: c.anchorY };
  if (prior && canonicalJson(storeCanvasOf(prior)) === canonicalJson(mine))
    return { canvas: prior.canvas, pivot: prior.pivot };
  return { canvas: { width, height }, pivot };
}

const neutral = (d) => canonicalJson({ ...d, rev: 0, lineage: { ...d.lineage, updatedAt: null } });

/**
 * storeToSprite(storeRoot, characterId, { checkoutId, prior }) → { doc, frames, sources }
 * `frames` maps every pool frame id to its PNG bytes; `sources` maps the store-held clips the
 * states name to { abs, sha256, ext } for saveSprite to copy into the bundle.
 */
export function storeToSprite(storeRoot, characterId, { checkoutId, prior } = {}) {
  const view = viewFor(storeRoot, readCharacter(storeRoot, characterId), checkoutId);
  const id = prior?.id ?? view.id;
  const ctx = {
    root: storeRoot,
    checkoutId,
    prior,
    bundle: bundlePaths(".", id),
    used: new Map(),
    sources: new Map(),
    pool: new Map(),
    frames: new Map(),
  };
  const states = view.actions.map((a) => stateOf(ctx, view, a)).filter(Boolean);
  const { canvas, pivot } = canvasOf(view, ctx.pool, prior);
  const costs = [...ctx.used.values()].map((s) => s.generation?.costUsd).filter(isPos);
  const doc = validateSprite({
    format: "pd-sprite",
    version: 1,
    id,
    rev: prior?.rev ?? 0,
    displayName:
      prior && view.displayName === storeName(prior) ? prior.displayName : view.displayName,
    kind: view.kind,
    canvas,
    pivot,
    pixelsPerUnit: prior?.pixelsPerUnit ?? null,
    identity: {
      reference: prior?.identity?.reference ?? null,
      descriptor: view.identity?.descriptor ?? "",
      styleNotes: view.identity?.styleNotes ?? "",
    },
    sources: Object.fromEntries(ctx.used),
    frames: Object.fromEntries(ctx.pool),
    states,
    exports: prior?.exports ?? [],
    adoptedFrom: prior?.adoptedFrom ?? [],
    lineage: prior?.lineage ?? { parents: [], createdAt: null, updatedAt: null, actor: {} },
    cost: costs.length
      ? { totalUsd: Math.round(costs.reduce((a, b) => a + b, 0) * 1e6) / 1e6 }
      : (prior?.cost ?? { totalUsd: 0 }),
  });
  // Nothing changed but key order: hand back the record itself, so the save is byte-identical.
  const out = prior && neutral(prior) === neutral(doc) ? structuredClone(prior) : doc;
  return { doc: out, frames: ctx.frames, sources: ctx.sources };
}
