// Runs one art-gen JOB (art-gen-job-plan.mjs froze it) through the studio's own lifecycle, the
// ONE recording path every generation takes, studio page open or not:
//   1. the stored plan (plans/<digest>.json) already holds the request, refs and quote;
//   2. reserve() holds the job's whole quote under the budget caps and allocates one image id
//      per item; runOne writes each job record BEFORE it spawns jen-generate-cli;
//   3. each output is committed to the image collection the Images page lists, with its prompt,
//      refs (path + sha256), plan digest, layer placement and billing; then copied to --out IN THE
//      CALL'S RESOLVED CHECKOUT (o.target, art-write-root.mjs) under that asset's lock.
// A layered scene runs its composite first and conditions every derived layer on it (lineage).
import { randomUUID } from "node:crypto";
import { PERCEIVE_SHAPE } from "./art-gen-args-perceive.mjs";
import { deliver, layerOf, writeManifest } from "./art-gen-deliver.mjs";
import { frozenRef } from "./art-gen-job-plan.mjs";
import { layerManifest, siblingOut } from "./art-gen-layers.mjs";
import { perceptionOpts, publishItem, replayedJob } from "./art-gen-perceive-deliver.mjs";
import { jobCalls } from "./art-gen-price.mjs";
import { blobPath } from "./art-plan-store.mjs";
import { WriteTargetError } from "./art-write-root.mjs";
import { canonicalModelId } from "./image-model-profiles.mjs";
import { listBackends } from "./sprite-studio-backends.mjs";
import { reserve, spendCaps } from "./sprite-studio-budget.mjs";
import { allocateImageIds } from "./sprite-studio-collection.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { releaseUnsubmitted, runOne } from "./sprite-studio-image-item.mjs";
import { beginLease as beginLeaseDefault, spawnGenerateCli } from "./sprite-studio-image-run.mjs";
import { NOT_STARTED } from "./sprite-studio-paid-work.mjs";

const isDerived = (it) => Boolean(it.layer && it.layer.role !== "composite");

const str = (maxLength, description) => ({ type: "string", maxLength, description });
const REF = {
  type: "object",
  properties: {
    role: str(16, "pose | style | background | character | object"),
    path: str(400, "repo-relative"),
    // Or one version of an asset in ANY working copy (art_show): read there, pinned by its bytes.
    pathId: { type: "string", pattern: "^p-[0-9a-f]{24}$" },
    sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
  },
  required: ["role"],
  additionalProperties: false,
};
const ITEM = {
  prompt: str(4000, "what to draw"),
  out: str(400, "repo-relative .png the result is also written to"),
  label: str(120, "a short name"),
  backend: str(64, "image backend"),
  model: str(64, "image model"),
  size: str(16, "e.g. 1024x1024"),
  quality: str(16, "the model's quality tier"),
  seed: { type: "integer", minimum: 0 },
  character: str(64, "identity-sheet name: regenerate from its approved baseline"),
  refs: { type: "array", items: REF, maxItems: 16 },
  background: { type: "string", enum: ["transparent", "opaque"] },
  assetType: str(32, "a prompt-recipe asset type"),
  outputFormat: { type: "string", enum: ["png", "jpeg", "webp"] },
  allowPaintedText: { type: "boolean" },
};
// A --batch entry also takes count (n is jen-generate-cli's alias); workflow is refused with a reason.
// The top-level fields already say what each one is: an entry repeats them bare (tool-schema bytes).
const bare = ({ description: _d, ...rest }) => rest;
const BATCH_ITEM = {
  ...Object.fromEntries(Object.entries(ITEM).map(([k, v]) => [k, k === "refs" ? v : bare(v)])),
  count: { type: "integer", minimum: 1, maximum: 9 },
  n: { type: "integer", minimum: 1, maximum: 9, description: "alias of count" },
  reuse: { type: "boolean", description: "false: always generate afresh" },
  intent: str(200, "what it must read as in play"),
  workflow: str(400, "not supported yet: refused"),
};
const LAYER = {
  type: "object",
  properties: {
    name: str(41, "layer name"),
    prompt: str(1000, "what the element is"),
    z: { type: "integer", minimum: 0, maximum: 99 },
  },
  required: ["name", "prompt"],
  additionalProperties: false,
};

/** The jen-generate-cli surface art_generate_image takes as a job (any one makes it a job). */
export const JOB_SHAPE = {
  out: ITEM.out,
  character: ITEM.character,
  refs: ITEM.refs,
  outputFormat: ITEM.outputFormat,
  allowPaintedText: ITEM.allowPaintedText,
  noTaste: { type: "boolean" },
  artDirection: str(400, "repo-relative art-direction.json to style against"),
  probe: { type: "boolean" },
  probeLive: { type: "boolean" },
  batch: {
    type: "array",
    minItems: 1,
    maxItems: 9,
    items: {
      type: "object",
      properties: BATCH_ITEM,
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  layers: { type: "array", minItems: 1, maxItems: 7, items: LAYER },
  perceive: PERCEIVE_SHAPE,
};

/**
 * The declared price for an unpriced model. NOT on the agent-reachable MCP schema: only the
 * proven human terminal's in-process art-gen run adds it (humanOnlyActions).
 */
export const HUMAN_ONLY_SHAPE = {
  allowUnpricedSpend: { type: "number", minimum: 0, description: "declared per-image USD" },
};

/** `actions` with art_generate_image's schema widened by HUMAN_ONLY_SHAPE, for that one path. */
export const humanOnlyActions = (actions) =>
  actions.map((a) =>
    a.name !== "art_generate_image"
      ? a
      : {
          ...a,
          schema: { ...a.schema, properties: { ...a.schema.properties, ...HUMAN_ONLY_SHAPE } },
        },
  );

function checkKeys(studio, items) {
  const backends = listBackends(studio.cfg ?? {});
  for (const b of new Set(items.map((i) => i.backend))) {
    const be = backends.find((x) => x.backend === b);
    if (!be?.keyPresent)
      throw new StoreError("NO_BACKEND", be?.disabledReason ?? `no key for ${b}`);
  }
}

function itemOpts(plan, it, i, ctx) {
  const { repoRoot, art, sourceId } = ctx;
  const base = {
    prompt: it.prompt,
    subject: plan.subject,
    characterId: plan.characterId ?? null,
    backend: it.backend,
    model: it.model,
    size: it.size,
    quality: it.quality,
    assetType: it.assetType,
    background: it.background,
    seed: it.seed,
    label: it.label || undefined,
    intent: it.intent || undefined,
    cliLabel: it.label || undefined,
    fromImageId: isDerived(it) ? sourceId : (plan.fromImageId ?? undefined),
    fromImageRole: isDerived(it) ? "background" : undefined,
    extraRefs: plan.refs.filter((r) => r.item === i).map((r) => frozenRef(repoRoot, r)),
    artDirectionPath: art.path,
    artDirectionFingerprint: art.fingerprint,
    passthrough: {
      character: it.character,
      allowPaintedText: it.allowPaintedText,
      ...plan.flags,
      // Only an item the catalogue cannot price carries the declared figure to the CLI.
      ...(Number.isFinite(it.declaredUsd) ? { allowUnpricedSpend: it.declaredUsd } : {}),
    },
    job: {
      planDigest: ctx.planDigest,
      item: i,
      out: it.out ?? null,
      layer: it.layer ?? null,
      ...(it.reuseKey ? { reuseKey: it.reuseKey } : {}),
    },
    operationId: ctx.operationId,
    idempotencyKey: ctx.idempotencyKey,
    actor: ctx.actor,
  };
  return it.perception ? { ...base, ...perceptionOpts(ctx, plan, it, i, base) } : base;
}

/**
 * generateJob(studio, plan, planDigest, o) -> the batch envelope plus per-item results (and, for a
 * layered scene, the placement manifest, also written beside the composite's --out).
 * o = { idempotencyKey, operationId?, actor, actorEnv, approved, runCli?, beginLease?, target,
 *       itemOpts?, publish?, replay? }: optional hooks for a caller with its own per-item request
 * (itemOpts(opts, item, i) -> opts), its own publication (publish(envelope) replaces the per-item
 * --out delivery; it gets the whole envelope) and its own replay (replay(reservation)).
 * `target` (art-write-root.mjs) is where every --out lands; a job with an --out and no target is
 * refused before anything is reserved (no fallback to the studio's own root).
 */
export async function generateJob(studio, plan, planDigest, o) {
  const repoRoot = studio.repoRoot ?? ".";
  const now = studio.now ?? (() => new Date().toISOString());
  const items = plan.items;
  if (items.some((it) => it.out) && !o.target)
    throw new WriteTargetError("WORKDIR_REQUIRED", "an --out needs the checkout it is written in");
  checkKeys(studio, items);
  const art = plan.artDirection
    ? { path: blobPath(repoRoot, plan.artDirection), fingerprint: plan.artDirection.fingerprint }
    : { path: null, fingerprint: null };
  const operationId = o.operationId ?? `op_${randomUUID().replace(/-/g, "")}`;
  // Reused batch items (art-gen-reuse.mjs) are neither reserved nor spawned; only `fresh` is.
  const fresh = items.filter((it) => !it.reusedFrom);
  const reservation = !fresh.length
    ? { items: [], replayed: false }
    : reserve(studio.root, {
        operationId,
        idempotencyKey: o.idempotencyKey,
        count: fresh.length,
        worstCaseUsd: plan.quote.usd,
        requestDigest: planDigest,
        caps: studio.caps ?? spendCaps(studio.repoRoot ?? ".", process.env),
        approved: o.approved === true,
        runStartedAt: studio.runStartedAt,
        now,
        // Each model's monthly cap is checked on its own items' share of the quote.
        models: fresh.map((it) => canonicalModelId(it.model)),
        itemUsd: fresh.map((it) => (Number(it.usd) || 0) + (Number(it.probeUsd) || 0)),
        calls: jobCalls(fresh, { approved: o.approved === true, cfg: studio.cfg }),
        allocate: () => allocateImageIds(studio.root, fresh.length, { now }).imageIds,
      });
  if (reservation.replayed)
    return o.replay
      ? o.replay(reservation)
      : replayedJob(studio, { ...plan, items: fresh }, planDigest, reservation, o.target);
  const spawnCli = o.runCli ?? studio.runCli ?? spawnGenerateCli;
  const deps = {
    runCli: (x) => spawnCli({ ...x, actorEnv: o.actorEnv }),
    beginLease: o.beginLease ?? beginLeaseDefault,
    repoRoot,
    now,
  };
  const ctx = {
    repoRoot,
    art,
    planDigest,
    operationId,
    idempotencyKey: o.idempotencyKey,
    actor: o.actor,
    target: o.target,
    storeRoot: studio.root,
  };
  const results = [];
  for (const [i, it] of items.entries()) {
    if (it.reusedFrom) {
      const kept = { imageId: it.reusedFrom, ok: true, reused: true, actualUsd: 0 };
      results.push(deliver(ctx, studio.root, kept, it.out));
      continue;
    }
    const k = fresh.indexOf(it);
    const imageId = reservation.items[k];
    const orphan = isDerived(it) && !ctx.sourceId && "skipped: the composite did not store";
    const error = studio.paidWork?.closing ? NOT_STARTED : orphan;
    if (error) {
      releaseUnsubmitted(studio.root, operationId, imageId, it.usd, error);
      results.push({ imageId, ok: false, error, actualUsd: 0 });
      continue;
    }
    let r;
    try {
      const io = itemOpts(plan, it, i, ctx);
      r = await runOne(studio.root, o.itemOpts ? o.itemOpts(io, it, i) : io, imageId, {
        ...deps,
        perItemUsd: it.usd,
        targetRoot: o.target?.root,
      });
    } catch (e) {
      for (const [j, id] of reservation.items.entries())
        if (j > k)
          releaseUnsubmitted(
            studio.root,
            operationId,
            id,
            fresh[j].usd,
            `job aborted: ${e.message}`,
          );
      throw e;
    }
    if (!o.publish)
      r = it.perception ? publishItem(studio, r, o.target) : deliver(ctx, studio.root, r, it.out);
    if (it.layer) r.layer = layerOf(studio.root, r);
    if (it.layer?.role === "composite" && r.ok) ctx.sourceId = imageId;
    results.push(r);
  }
  const out = {
    ok: results.every((r) => r.ok && !r.error),
    operationId,
    planDigest,
    imageIds: results.map((r) => r.imageId),
    reservedUsd: plan.quote.usd,
    ...(plan.quote.warnings ? { warnings: plan.quote.warnings } : {}),
    actualUsd: Number(results.reduce((s, r) => s + (r.actualUsd ?? 0), 0).toFixed(6)),
    results,
  };
  if (items.some((it) => it.layer)) {
    out.manifest = layerManifest({ operationId, planDigest, items, results });
    const target = siblingOut(items[0].out, "layers")?.replace(/\.png$/i, ".json");
    if (target) out.manifestPath = writeManifest(o.target, target, out.manifest);
  }
  return o.publish ? o.publish(out) : out;
}
