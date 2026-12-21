// Art-registry provenance for the Sprite Studio pipeline: studio images, video takes and engine
// exports. Every function here is best-effort and NEVER throws — a paid image or clip must never
// fail because its provenance could not be written (recordArt swallows its own errors; the guards
// here cover everything around it). The registry lives in the REPO; studio code holds the STORE
// root, so the repo root is derived from it (a store root not shaped like one skips recording).
import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { loadIndex, registryPaths } from "./art-registry.mjs";
import { probeMedia } from "./art-registry-media.mjs";
import { actorFromEnv, recordArt, relinkArt, storeRefBlobs } from "./art-registry-record.mjs";
import { sheetFiles } from "./sprite-studio-checkout-state.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { MAGENTA_PROMPT_SUFFIX } from "./video-providers/prompt-suffix.mjs";

export const STUDIO_ACTOR_ENV = "human:studio-ui";
export const studioActor = () => actorFromEnv({ PD_ART_ACTOR: STUDIO_ACTOR_ENV });
const tryRead = (p) => {
  try {
    return readFileSync(p);
  } catch {
    return null;
  }
};

/** The repo that owns a store root (<repo>/<STORE_REL>), or null when the root has another shape. */
export function storeRepoRoot(root) {
  if (typeof root !== "string" || !root) return null;
  const abs = resolve(root);
  const tail = `${sep}${join(STORE_REL)}`;
  return abs.endsWith(tail) ? abs.slice(0, -tail.length) : null;
}

/** Snapshot a take's conditioning frames AT SUBMIT TIME as exact blobs. Missing file -> skipped. */
export function snapshotTakeRefs(repoRoot, request) {
  try {
    if (!repoRoot) return [];
    const imgs = request?.conditioningImages ?? {};
    const refs = [];
    for (const role of ["start", "end"]) {
      const p = imgs[role];
      const bytes = typeof p === "string" ? tryRead(p) : null;
      if (bytes) refs.push({ role, path: p, bytes });
    }
    return storeRefBlobs(repoRoot, refs);
  } catch {
    return [];
  }
}

// recordArt re-stores refs from bytes; a snapshotted RefEntry is rehydrated from its own blob so the
// record carries the SUBMIT-time bytes (same sha, same blob file), never the frame as it is now.
function rehydrate(repoRoot, entries) {
  const out = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    const bytes = e?.blob ? tryRead(join(registryPaths(repoRoot).dir, e.blob)) : null;
    if (bytes) out.push({ role: e.role, path: e.path, bytes, mimeType: mimeOf(e.blob) });
    else if (e) out.push({ role: e.role, url: e.url ?? null });
  }
  return out;
}
const mimeOf = (blob) =>
  /\.png$/i.test(blob) ? "image/png" : /\.jpe?g$/i.test(blob) ? "image/jpeg" : null;

/** D6: `sent` is the exact prompt (magenta suffix included); `user` is the same text without it. */
export function takePrompt(sent) {
  if (typeof sent !== "string") return { user: null, sent: null };
  const tail = `, ${MAGENTA_PROMPT_SUFFIX}`;
  const user = sent.endsWith(tail)
    ? sent.slice(0, -tail.length)
    : sent === MAGENTA_PROMPT_SUFFIX
      ? ""
      : sent;
  return { user, sent };
}

/** Register a charged take's clip. `after` is resolveTakeReservation's billing. Never throws. */
export function recordTake(repoRoot, { rec, after, clipPath } = {}) {
  try {
    const meta = rec?.provenanceMeta ?? {};
    const req = rec?.request ?? {};
    return recordArt(repoRoot, {
      files: [clipPath],
      origin: "generated",
      generator: {
        tool: "sprite-studio-take",
        provider: meta.providerId ?? null,
        model: meta.modelId ?? null,
        op: "video",
        params: {
          durationSec: req.durationSec,
          resolution: req.resolution,
          aspectRatio: req.aspectRatio,
        },
        requestId: rec?.providerJobId ?? null,
        tokenSlot: rec?.tokenSlot ?? null, // the token slot NAME that ran it, never the value
      },
      prompt: takePrompt(req.prompt),
      refs: rehydrate(repoRoot, meta.refs),
      cost: { estUsd: rec?.estimatedUsd, actualUsd: after?.actualUsd, basis: after?.billingBasis },
      character: rec?.characterId ?? null,
      // A take submitted by a playdreams tool call carries its actor from submit time.
      actor: meta.actor && typeof meta.actor === "object" ? meta.actor : studioActor(),
    });
  } catch (e) {
    return { artId: null, error: String(e?.code ?? "RECORD_FAILED") };
  }
}

/** A stored studio image: relink the CLI's record to the store file, else record it afresh. */
export function registerStudioImage(
  root,
  { artId, file, plan, item, prompt, billing, label, actor },
) {
  try {
    const repoRoot = storeRepoRoot(root);
    if (!repoRoot) return { artId: null };
    if (artId && relinkArt(repoRoot, { artId, path: file })) return { artId };
    const refs = (plan.refs ?? []).map((r) => ({
      role: r.role,
      path: r.path,
      bytes: tryRead(r.path),
    }));
    return recordArt(repoRoot, {
      files: [file],
      origin: "generated",
      generator: {
        tool: "sprite-studio-image",
        provider: item?.backendUsed ?? plan.backend ?? null,
        model: item?.modelUsed ?? plan.model ?? null,
        op: refs.length ? "edit" : "generate",
        params: plan,
      },
      prompt: { user: plan.prompt ?? null, sent: prompt ?? null },
      refs,
      cost: { estUsd: item?.estCostUsd, actualUsd: billing?.usd, basis: billing?.basis },
      label,
      actor: actor && typeof actor === "object" ? actor : studioActor(),
    });
  } catch (e) {
    return { artId: null, error: String(e?.code ?? "RECORD_FAILED") };
  }
}

// The clip record each exported sheet came from: sheet meta (by png sha) -> take -> clip.mp4 sha.
// `checkoutId`: the selection state the export read (its own sheet files; plan 2026-11-18 §9.6).
function clipParents(root, repoRoot, characterId, checkoutId) {
  const byPngSha = new Map();
  let index = null;
  for (const a of readCharacter(root, characterId).actions ?? []) {
    try {
      const metaPath = sheetFiles(root, characterId, a.id, checkoutId).meta;
      const meta = JSON.parse(readFileSync(metaPath, "utf8"));
      const takeId = meta?.provenance?.takeId;
      if (!takeId || !meta.page?.sha256) continue;
      const clip = join(paths(root).takeDir(characterId, a.id, takeId), "clip.mp4");
      const sha = probeMedia(clip).sha256;
      index ??= loadIndex(repoRoot);
      const hit = (index.bySha.get(sha) ?? []).find((r) => r.origin !== "derived");
      if (hit) byPngSha.set(meta.page.sha256, hit.artId);
    } catch {} // no sheet / no clip on disk: the png is recorded with no parent
  }
  return byPngSha;
}

/** Register every .png an export wrote (paths relative to `baseDir`) as derived art. Never throws. */
export function recordExport(
  root,
  { repoRoot, characterId, engine, baseDir, files, actor, checkoutId },
) {
  try {
    if (!repoRoot) return [];
    const pngs = (files ?? []).filter((f) => /\.png$/i.test(f));
    const abs = pngs.map((f) => (isAbsolute(f) ? f : join(baseDir, f)));
    const parents = clipParents(root, repoRoot, characterId, checkoutId);
    return abs.map((file) => {
      let parent = null;
      try {
        parent = parents.get(probeMedia(file).sha256) ?? null;
      } catch {}
      return recordArt(repoRoot, {
        files: [file],
        origin: "derived",
        generator: { tool: "sprite-studio-export", provider: null, model: null, op: "export" },
        cost: { estUsd: 0, actualUsd: 0, basis: "free" },
        parents: parent ? [parent] : [],
        label: `${characterId}:${engine}`,
        character: characterId,
        actor: actor ?? actorFromEnv(),
      });
    });
  } catch {
    return [];
  }
}
