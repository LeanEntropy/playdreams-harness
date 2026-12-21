// The conditioning frames of a take: the START image (an explicit pick, else the subject's primary
// reference) and, for a model whose catalogue conditioning includes "start+end", an END image.
// An explicit pick comes from the Gallery or the collection through the "Open from gallery"
// resolver (contained), and is FROZEN like an art-gen ref: its bytes go to the registry's blob
// store, the provider is handed the blob, and the take's record keeps { role, sha256, blob, artId |
// imageId, path }. An end frame for a start-only model (Wan 2.2 on either host) is refused before
// the reservation, with the reason the Generate modal shows on its disabled End slot.
import { readFileSync } from "node:fs";
import { blobPath } from "./art-plan-store.mjs";
import { storeRefBlobs } from "./art-registry-record.mjs";
import { readImage } from "./sprite-studio-collection.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { resolvePick } from "./sprite-studio-open.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

export const FRAME_FIELDS = ["startImage", "endImage"];
const SEL_RE = /^(i-\d{3,6}|[A-Za-z0-9-]{1,100})$/;
// The two fields as an action schema (art_generate_take): a collection id or a Gallery art id.
const FRAME = { type: "string", pattern: SEL_RE.source.replace("\\d", "[0-9]") };
export const FRAME_SCHEMA = Object.freeze({
  startImage: {
    ...FRAME,
    description: "start frame: i-NNN or a Gallery art id (default: the primary reference)",
  },
  endImage: {
    ...FRAME,
    description: "end frame; only models whose conditioning includes start+end",
  },
});

/** Whether a catalogue model can take an end frame, and if not, why (the modal's hover text). */
export function endFrameSupport(model) {
  if ((model?.conditioning ?? []).includes("start+end")) return { ok: true, reason: null };
  return {
    ok: false,
    reason: `${model?.label ?? model?.id ?? "This model"} takes a start frame only (no end-frame conditioning)`,
  };
}

function frozen(studio, role, sel) {
  if (typeof sel !== "string" || !SEL_RE.test(sel))
    throw new StoreError(
      "BAD_FIELD",
      `${role}Image must be a collection image id (i-NNN) or a Gallery art id`,
    );
  const pick = resolvePick(studio, { id: sel }, "image");
  const repoRoot = studio.repoRoot;
  const [pinned] = storeRefBlobs(repoRoot, [
    { role, path: pick.abs, bytes: readFileSync(pick.abs) },
  ]);
  if (!pinned?.blob) throw new StoreError("BAD_FIELD", `the ${role} image could not be frozen`);
  return {
    abs: blobPath(repoRoot, pinned),
    ref: {
      role,
      sha256: pinned.sha256,
      blob: pinned.blob,
      ...(pick.imageId ? { imageId: pick.imageId } : { artId: pick.artId }),
      path: pick.rel,
    },
  };
}

/**
 * { conditioning, conditioningImages, conditioningRefs?, startImageId?, startImage?, endImage? }
 * for a take body, or {} for a model that declares no conditioning (test stubs). Throws
 * StoreError before anything is reserved.
 */
export function takeConditioning(studio, characterId, model, body = {}) {
  const cond = model.conditioning ?? [];
  if (!cond.includes("start")) {
    if (body.startImage !== undefined || body.endImage !== undefined)
      throw new StoreError("BAD_FIELD", `${model.label ?? model.id} takes no conditioning image`);
    return {};
  }
  // The cheapest refusal first: an end frame the model cannot take, before anything is read.
  const support = endFrameSupport(model);
  if (body.endImage !== undefined && !support.ok)
    throw new StoreError("END_FRAME_UNSUPPORTED", support.reason);
  const out = { conditioning: "start", conditioningImages: {} };
  const refs = [];
  if (body.startImage !== undefined) {
    const f = frozen(studio, "start", body.startImage);
    out.conditioningImages.start = f.abs;
    out.startImage = body.startImage;
    refs.push(f.ref);
  } else {
    const imageId = readCharacter(studio.root, characterId).identity?.referenceImageId;
    if (!imageId)
      throw new StoreError(
        "NO_REFERENCE",
        `"${characterId}" has no primary reference image; ${model.label ?? model.id} animates from it as the start frame — add or pin one first, or pick a start image`,
      );
    const rec = readImage(studio.root, imageId);
    out.conditioningImages.start = paths(studio.root).imageFile(rec.imageId, rec.slug);
    out.startImageId = imageId;
  }
  if (body.endImage !== undefined) {
    const f = frozen(studio, "end", body.endImage);
    out.conditioning = "start+end";
    out.conditioningImages.end = f.abs;
    out.endImage = body.endImage;
    refs.push(f.ref);
  }
  if (refs.length) out.conditioningRefs = refs;
  return out;
}
