// Publishing a stored perception map's outputs, idempotently and resumably. The map is already a
// studio image (billing resolved there, never again); this decodes it against the PINNED source blob
// (never the live file), publishes each output once per derivation key (8-bit ones as studio images
// with source "derived", the depth files in the store's perception dir), registers every file as
// derived from the map, copies the primary and its siblings to --out under the asset lock, and
// writes the manifest LAST (temp + rename): manifest present = complete. `perceive-decode --map`
// re-runs this for free; a retry of a replayed reservation calls it when the manifest is missing.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { recordDerived } from "./art-derive-record.mjs";
import { blobPath } from "./art-plan-store.mjs";
import { pathKey } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { resolveWritePath, withAssetLock } from "./art-write-root.mjs";
import { DECODER_VERSION } from "./perception-decode.mjs";
import { decodeOutputs, derivationKey } from "./perception-outputs.mjs";
import { decodePng } from "./png-codec.mjs";
import { allocateImageIds, putImage, readImage } from "./sprite-studio-collection.mjs";
import { readJson, writeFileAtomic, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";

export const MANIFEST_VERSION = 1;
const sha = (b) => createHash("sha256").update(b).digest("hex");
const slash = (p) => p.split("\\").join("/");

/** The store dir of one map's outputs and manifest. */
export const perceptionDir = (storeRoot, mapImageId) => join(storeRoot, "perception", mapImageId);
export const manifestPath = (storeRoot, mapImageId) =>
  join(perceptionDir(storeRoot, mapImageId), "perception.json");

/** The manifest when it is complete for the current decoder, else null. */
export function currentManifest(storeRoot, mapImageId, mode) {
  const m = readJson(manifestPath(storeRoot, mapImageId), null);
  return m && m.versions?.decoder === DECODER_VERSION[mode] ? m : null;
}

const slugFor = (base, kind) =>
  `${String(base || "map").slice(0, 47 - kind.length - 1)}-${kind}`.replace(/^-+|-+$/g, "");

function storeOutput(root, rec, f, key, studio) {
  if (!studio) {
    const file = join(perceptionDir(root, rec.imageId), `${f.kind}.${f.ext}`);
    writeFileAtomic(file, f.bytes, join(perceptionDir(root, rec.imageId), ".staging"));
    return { file };
  }
  return storeDerivedImage(root, {
    pngBytes: f.bytes,
    parent: rec,
    kind: f.kind,
    generation: {
      op: "perceive",
      perception: { kind: f.kind, mapImageId: rec.imageId, derivationKey: key },
    },
  });
}

/**
 * Store PNG bytes as a derived studio image of `parent` (a stored image record): a fresh id, slug
 * `<parent slug>-<kind>`, source "derived", lineage parent = parent.imageId, no billing. `generation`
 * extends the record's generation block (op, op-specific fields). Returns { imageId, file }.
 */
export function storeDerivedImage(root, { pngBytes, parent, kind, generation = {} }) {
  const { width: w, height: h } = decodePng(pngBytes);
  const [imageId] = allocateImageIds(root, 1).imageIds;
  const { image } = putImage(root, {
    imageId,
    pngBytes,
    slug: slugFor(parent.slug, kind),
    displayName: `${parent.displayName ?? parent.imageId} ${kind}`,
    source: "derived",
    w,
    h,
    operationId: parent.operationId ?? null,
    jobId: imageId,
    generation: {
      derivedFrom: parent.imageId,
      subject: parent.generation?.subject ?? null,
      ...generation,
    },
    billing: {},
  });
  return { imageId, file: paths(root).imageFile(imageId, image.slug) };
}

function deliverTo(ctx, file, dest, label) {
  const abs = resolveWritePath(ctx.target, dest);
  withAssetLock(ctx.repoRoot, ctx.target, pathKey(dest), () => {
    mkdirSync(dirname(abs), { recursive: true });
    copyFileSync(file, abs);
  });
  recordArt(ctx.target.root, {
    files: [abs],
    origin: "derived",
    generator: { tool: "art-perceive", provider: null, model: null, op: "deliver" },
    cost: { estUsd: 0, actualUsd: 0, basis: "free" },
    parents: [],
    label,
  });
}

/**
 * publishPerception(studio, mapImageId, o) -> { ok, status, reasons, manifest, manifestPath, out? }.
 * o = { target?, failAfter? (tests: throw after N new outputs) }. Safe to call again at any point.
 */
export function publishPerception(studio, mapImageId, o = {}) {
  const root = studio.root;
  const repoRoot = studio.repoRoot ?? ".";
  const rec = readImage(root, mapImageId);
  const spec = rec.generation?.perception;
  if (!spec) throw new StoreError("BAD_FIELD", `${mapImageId} is not a perception map`);
  const done = currentManifest(root, mapImageId, spec.mode);
  if (done)
    return {
      ok: true,
      adopted: true,
      status: done.status,
      reasons: done.reasons,
      manifest: done,
      manifestPath: manifestPath(root, mapImageId),
    };
  const dir = perceptionDir(root, mapImageId);
  const mapFile = paths(root).imageFile(rec.imageId, rec.slug);
  const mapBytes = readFileSync(mapFile);
  const srcBytes = readFileSync(blobPath(repoRoot, spec.source));
  const ids = { mapSha256: sha(mapBytes), sourceSha256: spec.source.sha256 };
  const dec = decodeOutputs(spec, decodePng(mapBytes), decodePng(srcBytes));
  const ledger = join(dir, "published.json");
  const published = readJson(ledger, {});
  const outputs = [];
  let fresh = 0;
  for (const f of dec.files) {
    const key = derivationKey(spec, ids, f.kind);
    const studioKind = spec.outputs.find((x) => x.kind === f.kind)?.studio ?? false;
    let at = published[key];
    if (!at || !existsSync(join(root, at.path))) {
      const s = storeOutput(root, rec, f, key, studioKind);
      recordDerived(repoRoot, {
        file: s.file,
        from: mapFile,
        tool: "art-perceive",
        op: spec.mode,
        params: { derivationKey: key },
      });
      at = {
        kind: f.kind,
        path: slash(relative(root, s.file)),
        ...(s.imageId ? { imageId: s.imageId } : {}),
      };
      published[key] = at;
      writeJsonAtomic(ledger, published, join(dir, ".staging"));
      fresh++;
      if (o.failAfter !== undefined && fresh >= o.failAfter)
        throw new Error("injected failure after an output");
    }
    outputs.push({
      ...at,
      derivationKey: key,
      ...(f.kind === "normal" ? { convention: "opengl-y-up", space: "camera" } : {}),
    });
  }
  const delivered = [];
  const ctx = { target: o.target, repoRoot };
  if (o.target)
    for (const d of spec.destinations ?? []) {
      const hit = outputs.find((x) => x.kind === d.kind);
      if (hit) {
        deliverTo(ctx, join(root, hit.path), d.path, rec.displayName ?? null);
        delivered.push(d.path);
      }
    }
  const manifest = {
    v: MANIFEST_VERSION,
    operationId: rec.operationId ?? null,
    planDigest: rec.generation?.planDigest ?? null,
    source: {
      ...(spec.source.imageId ? { imageId: spec.source.imageId } : { path: spec.source.rel }),
      blobSha256: spec.source.sha256,
      w: spec.source.w,
      h: spec.source.h,
    },
    map: {
      imageId: rec.imageId,
      sha256: ids.mapSha256,
      w: rec.w,
      h: rec.h,
      ratio: spec.transform.ratio,
      tier: spec.tier,
      thinking: spec.thinking,
    },
    transform: spec.transform,
    versions: spec.versions,
    outputs,
    delivered,
    checks: dec.checks,
    status: dec.status,
    reasons: dec.reasons,
    cost: {
      estimateUsd: spec.estimateUsd ?? null,
      worstCaseUsd: spec.worstCaseUsd ?? null,
      actualUsd: rec.billing?.usd ?? null,
    },
  };
  const mPath = manifestPath(root, mapImageId);
  writeJsonAtomic(mPath, manifest, join(dir, ".staging"));
  const copy = (spec.destinations ?? []).find((d) => d.kind === "manifest");
  if (o.target && copy) {
    deliverTo(ctx, mPath, copy.path, null);
    delivered.push(copy.path);
  }
  rmSync(join(dir, ".staging"), { recursive: true, force: true }); // write-root: store-only perception dir
  return { ok: true, status: dec.status, reasons: dec.reasons, manifest, manifestPath: mPath };
}

/** A job item's result with its perception outputs published (or the failure, the map kept). */
export function publishItem(studio, r, target) {
  if (!r.ok) return r;
  try {
    const p = publishPerception(studio, r.imageId, {
      target,
      failAfter: studio.perceptionFailAfter,
    });
    return {
      ...r,
      perception: {
        status: p.status,
        reasons: p.reasons,
        outputs: p.manifest.outputs,
        manifestPath: p.manifestPath,
      },
      ...(p.manifest.delivered.length ? { out: p.manifest.delivered[0] } : {}),
    };
  } catch (e) {
    return {
      ...r,
      error: `stored map ${r.imageId} but could not publish its outputs: ${e.message} (resume: art-gen.mjs perceive-decode --map ${r.imageId})`,
    };
  }
}

/** A replayed reservation: resume any perception map whose manifest is missing (free). */
export function replayedJob(studio, plan, planDigest, reservation, target) {
  const base = {
    ok: true,
    replayed: true,
    operationId: reservation.operationId,
    imageIds: reservation.items,
    planDigest,
  };
  if (!plan.items.some((it) => it.perception)) return base;
  const results = reservation.items.map((id, i) => {
    let rec;
    try {
      rec = readImage(studio.root, id);
    } catch {
      return { imageId: id, ok: false, error: "the map was not stored" };
    }
    if (currentManifest(studio.root, id, plan.items[i].perception.mode))
      return { imageId: id, ok: true, resumed: false };
    return { ...publishItem(studio, { imageId: rec.imageId, ok: true }, target), resumed: true };
  });
  return { ...base, results };
}

/**
 * The runOne overrides for a perception item: the CLI request file (the template, the frozen
 * transform and the pinned source blob path), no extra refs or art direction, and the perception
 * block the map's record carries (source pinned by sha256 + blob, so a resume never needs the plan).
 */
export function perceptionOpts(ctx, plan, it, i, base) {
  const ref = plan.refs.find((r) => r.item === i);
  const spec = {
    ...it.perception,
    source: { ...it.perception.source, sha256: ref.sha256, blob: ref.blob },
  };
  const file = join(
    paths(ctx.storeRoot).tmp,
    `perception-${ctx.planDigest.slice(0, 16)}-${i}.json`,
  );
  const req = {
    ...spec,
    prompt: it.prompt,
    model: it.model,
    sourcePath: blobPath(ctx.repoRoot, ref),
  };
  writeFileAtomic(file, `${JSON.stringify(req)}\n`, paths(ctx.storeRoot).tmp);
  return {
    extraRefs: [],
    artDirectionPath: null,
    artDirectionFingerprint: null,
    passthrough: { ...base.passthrough, noTaste: true, perception: file },
    job: { ...base.job, perception: spec },
  };
}
