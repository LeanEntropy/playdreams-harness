// Returned bytes -> a stored image, or the reason there isn't one. This is the half of the
// lifecycle that judges PIXELS; sprite-studio-image-item.mjs keeps the half that judges MONEY, and
// the two are deliberately independent: a rejection here never un-spends what the provider
// already charged.
import { readFileSync } from "node:fs";
import { placementOf } from "./art-gen-layers.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { verifyAlphaFile } from "./sprite-studio-alpha.mjs";
import { putImage } from "./sprite-studio-collection.mjs";
import { promptSha256 } from "./sprite-studio-image-args.mjs";
import { displayNameFrom, slugFrom } from "./sprite-studio-image-naming.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { bindReference } from "./sprite-studio-references.mjs";
import { coverCrop } from "./sprite-studio-size-fit.mjs";
import { MAX_DIM, MAX_PIXELS } from "./sprite-studio-store.mjs";
import { registerStudioImage } from "./sprite-studio-take-provenance.mjs";

/**
 * An art-gen job's part of the record: the stored plan it ran, its prompt, every ref with its
 * repo-relative path and sha256, the character, the output target, the actor and, for a layered
 * scene, the layer's name, z-order and measured placement in composite pixel space.
 */
function jobFields(opts, plan, decoded) {
  const { planDigest, item, out, layer } = opts.job;
  return {
    planDigest,
    jobItem: item,
    prompt: opts.prompt,
    refs: plan.refs.map((r) => ({
      role: r.role,
      ...(r.imageId ? { imageId: r.imageId } : {}),
      ...(r.rel ? { path: r.rel, sha256: r.sha256 } : {}),
    })),
    character: plan.passthrough?.character ?? null,
    out,
    actor: opts.actor ? `${opts.actor.type}:${opts.actor.name ?? ""}` : null,
    ...(layer ? { layer: placementOf(layer, decoded) } : {}),
    ...(opts.job.perception ? { perception: opts.job.perception } : {}),
    ...(opts.job.reuseKey ? { reuseKey: opts.job.reuseKey } : {}), // art-gen-reuse.mjs
    ...(opts.intent ? { intent: opts.intent } : {}), // what it must read as in play
  };
}

// Validate BEFORE an image exists, then commit the canonical bytes. `stored` is null on every
// refusal. The alpha verdict is reported as-is: deliberately NO tailored recovery text is hung off
// a particular verdict string, because "no-alpha-channel" is unreachable through this path
// (decodePng always upsamples to RGBA and discards the source colour type, so a genuinely
// alpha-less PNG grades "fully-opaque" — still correctly rejected, just mislabelled). A branch on
// it would be dead code.
export function commitImage(root, opts, plan, imageId, item, composed, { billing, now }) {
  const check = verifyAlphaFile(item.outPath, {
    requireTransparent: plan.background === "transparent",
  });
  if (!check.ok) return { verdict: check.verdict, failure: check.failure, stored: null };
  const raw = decodePng(readFileSync(item.outPath));
  // "Same as original": the model generated its closest priced size; the stored image is scaled
  // to cover the source's exact dimensions and centre-cropped to them.
  const fit = opts.targetSize;
  const decoded = fit ? coverCrop(raw, fit.w, fit.h) : raw;
  if (
    decoded.width > MAX_DIM ||
    decoded.height > MAX_DIM ||
    decoded.width * decoded.height > MAX_PIXELS
  )
    return {
      verdict: check.verdict,
      failure: `${decoded.width}x${decoded.height} exceeds the image cap`,
      stored: null,
    };
  // The slug is derived ONCE, here, and frozen. A later displayName or tag edit never rewrites
  // it: every stored path stays immutable, a rename would be an unlink plus a write with a crash
  // window in the middle, and the media URL would stop being stable. The on-disk tail can
  // therefore drift from the current name — that is the whole of the cost, it is visible on the
  // record (which carries both), and the download filename is always current.
  const naming = { label: opts.label, prompt: opts.prompt, assetType: plan.assetType };
  const { image } = putImage(root, {
    imageId,
    pngBytes: encodePng({ width: decoded.width, height: decoded.height, data: decoded.data }),
    slug: slugFrom(naming),
    displayName: displayNameFrom(naming),
    source: "generated",
    w: decoded.width,
    h: decoded.height,
    operationId: opts.operationId,
    jobId: imageId,
    alpha: { verdict: check.verdict, verified: check.verdict === "transparent-ok" },
    generation: {
      backend: item.backendUsed ?? plan.backend,
      model: item.modelUsed ?? plan.model,
      op: plan.refs.length ? "edits" : "generations",
      size: plan.size,
      ...(fit ? { fittedTo: `${fit.w}x${fit.h}` } : {}),
      quality: plan.quality,
      assetType: plan.assetType,
      background: plan.background,
      outputFormat: "png",
      seed: plan.seed,
      promptSha256: promptSha256(composed),
      refs: plan.refs.map((r) => ({ role: r.role, imageId: r.imageId })),
      derivedFrom: opts.fromImageId ?? null,
      // The slug the image is filed under (the Images page's subject facet); absent before it.
      subject: opts.subject ?? opts.characterId ?? null,
      artDirectionFingerprint: opts.artDirectionFingerprint ?? null,
      ...(opts.job ? jobFields(opts, plan, decoded) : {}),
    },
    billing,
    // `now` is threaded from the lifecycle's own clock, not read off opts: a caller injecting
    // deps.now without opts.now would otherwise stamp the image differently from its job record.
    now: () => now(),
  });
  // Provenance: the CLI recorded the tmp file; point that record at the stored image (or record it
  // afresh when the CLI gave no artId). Never throws — a stored image is never failed by this.
  registerStudioImage(root, {
    artId: item.artId,
    file: paths(root).imageFile(imageId, image.slug),
    plan,
    item,
    prompt: composed,
    billing,
    label: opts.label ?? null,
    actor: opts.actor,
  });
  // BIND SECOND, and only when a subject was named. The other order would write a pointer to a
  // record that does not exist yet — a dangling pointer for the width of the window. A bind that
  // throws leaves a perfectly good UNBOUND image, which is a state the whole design handles, so
  // it is reported as a failure of the request rather than unwound.
  let boundTo = null;
  let failure = null;
  if (opts.characterId != null) {
    try {
      bindReference(root, opts.characterId, {
        imageId,
        label: opts.label ?? "",
        makePrimary: opts.makePrimary ?? false,
        now,
      });
      boundTo = opts.characterId;
    } catch (e) {
      failure = `stored ${imageId} but could not bind it to "${opts.characterId}": ${e.message}`;
    }
  }
  return {
    verdict: check.verdict,
    failure,
    stored: { imageId, slug: image.slug, file: image.file, boundTo },
  };
}
