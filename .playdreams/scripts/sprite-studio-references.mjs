// A subject's reference is a BINDING and nothing else: it names an image id in the store-level
// collection. The bytes, the provenance, the alpha verdict and the money live on the image
// record, where they belong to the image rather than to whoever happens to point at it.
//
// WHY THE BINDING LIVES ON THE SUBJECT. Invalidation is triggered by "THIS SUBJECT's active base
// reference changed" — a per-subject fact. Storing usage on the image instead would mean fanning
// invalidation out from one image to every subject naming it, and keeping per-subject render
// settings on a record several subjects share. So: an image is never invalidated. A subject's
// downstream artefacts are, when its binding moves — including when a delete moves it to null.
import { assertBindable, readImage } from "./sprite-studio-collection.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { referenceInvalidation } from "./sprite-studio-recipes.mjs";
import { mutateCharacter, noChange, readCharacter } from "./sprite-studio-store-core.mjs";

const defaultNow = () => new Date().toISOString();

// The wire caps the label too (sprite-studio-api.mjs's MAX_LABEL). This is the store's own cap,
// so an in-process caller that is not the HTTP layer cannot write an unbounded — or non-string —
// value into a sprite set. It can only refuse what the boundary already refuses.
const MAX_LABEL = 120;

function assertLabel(label) {
  if (typeof label !== "string" || label.length > MAX_LABEL)
    throw new StoreError("BAD_FIELD", `label must be a string of at most ${MAX_LABEL} characters`);
  return label;
}

export function bindReference(root, characterId, opts) {
  const { imageId, label = "", makePrimary = false, ifMatchRev, now = defaultNow } = opts;
  assertLabel(label);
  // Type-checked, not truthiness-coerced, for the same reason the label is: an in-process caller
  // that is not the HTTP boundary must not be able to smuggle a value past it. `makePrimary: "no"`
  // reading as TRUE would move the pointer that drives the entire invalidation cascade.
  if (typeof makePrimary !== "boolean")
    throw new StoreError(
      "BAD_FIELD",
      `makePrimary must be a boolean — got ${JSON.stringify(makePrimary)}`,
    );

  // THE GENERATION COUNTER IS DELETED, NOT MOVED. `addReference` used to bump
  // `totals.imageGenerations` here, and that was sound only because every call minted new
  // immutable bytes: the increment was unrepeatable by construction. A BINDING is repeatable —
  // bind, unbind, re-bind the same image on the same subject and the counter climbs with the
  // number of UI clicks, not the number of images. Nothing reads the field (`libraryEntry`
  // exposes referenceCount and spendUsd, never this), so counting generations belongs to
  // whatever commits an image into the collection, never to whoever points at one.
  // Prove the image exists and is not mid-delete BEFORE the transaction opens. A binding that
  // names a missing image is a dangling pointer — the one state nothing in the store handles.
  //
  // TWO DISTINCT FACTS, TWO CODES: readImage's assertImageId refuses a non-canonical id as
  // BAD_ID (a caller bug), and a canonical id with no record as NOT_FOUND (a missing image).
  // The ONE deliberate merge here is assertBindable's: a record marked `deleting` is reported
  // NOT_FOUND, because to something trying to attach to it, it is already gone.
  //
  // KNOWN RACE, owned by the delete cascade (Task 39) and not fixable here: this read takes the
  // images lock, the commit below takes the character lock, and the two are not one hold. A
  // cascade that marks + unbinds between them leaves a binding it already swept past. The
  // cascade re-runs (unbind is idempotent) and reindexImages sweeps the bytes, so the residue is
  // a binding to a removed record — which listBindings renders as `image: null`, not as a crash.
  assertBindable(readImage(root, imageId));
  const out = mutateCharacter(
    root,
    characterId,
    (draft) => {
      if (draft.identity.references.some((b) => b.imageId === imageId))
        throw new StoreError("ID_TAKEN", `"${characterId}" is already bound to ${imageId}`);
      // Captured BEFORE the push. See the return value: this is R21's override, respelled.
      const hadNoBindings = draft.identity.references.length === 0;
      const before = { referenceImageId: draft.identity.referenceImageId };
      const binding = { imageId, boundAt: now(), label };
      draft.identity.references.push(binding);
      if (makePrimary || draft.identity.referenceImageId == null) {
        draft.identity.referenceImageId = imageId;
        draft.render.palette.refImageId = imageId;
        draft.registration.anchorRefImageId = imageId;
      }
      return {
        binding,
        hadNoBindings,
        invalidated: referenceInvalidation({
          before,
          after: { referenceImageId: draft.identity.referenceImageId },
        }).invalidates,
      };
    },
    { ifMatchRev, now },
  );
  return {
    rev: out.rev,
    imageId,
    binding: out.result.binding,
    referenceImageId: out.spriteSet.identity.referenceImageId,
    // R21, restated. referenceInvalidation has no notion of "nothing existed yet" — for a null
    // `before` it always returns the full six-item list — so a subject with NO bindings before
    // this call gets the deliberate override: no clean/matte/selection/normalized/sheet/export
    // artefact can address a binding that did not exist. A delete cascade can also leave a
    // subject at zero bindings, and the override is correct there for the same reason: the
    // cascade already ran the full invalidation on its way out.
    invalidated: out.result.hadNoBindings ? [] : out.result.invalidated,
  };
}

export function setPrimaryReference(root, characterId, opts) {
  const { imageId, ifMatchRev, now = defaultNow } = opts;
  const out = mutateCharacter(
    root,
    characterId,
    (draft) => {
      // NOT-BOUND is the fact this refuses, and it is decided against THIS SUBJECT's bindings —
      // never against the collection. An image that exists but is not bound here and an image
      // that does not exist at all are both "you cannot point at that", and the message says
      // which one this is. Repointing at an already-bound record mid-delete stays allowed: the
      // cascade unbinds it, and blocking here would only make a subject unrecoverable.
      if (!draft.identity.references.some((b) => b.imageId === imageId))
        throw new StoreError("NOT_FOUND", `character "${characterId}" is not bound to ${imageId}`);
      const before = { referenceImageId: draft.identity.referenceImageId };
      draft.identity.referenceImageId = imageId;
      draft.render.palette.refImageId = imageId;
      draft.registration.anchorRefImageId = imageId;
      return referenceInvalidation({ before, after: { referenceImageId: imageId } }).invalidates;
    },
    { ifMatchRev, now },
  );
  return { rev: out.rev, referenceImageId: imageId, invalidated: out.result };
}

/**
 * Drop a binding. IDEMPOTENT by design — an absent binding is `removed: false`, not a throw —
 * because the delete cascade re-runs this after a crash and must be able to finish rather than
 * fail on the subjects it already unbound.
 *
 * Clearing the PRIMARY leaves the subject valid-but-UNBOUND, which is the state newSpriteSet
 * already starts in and the bind path already handles. No `broken` state is invented: it would
 * be a new value with no consumer, no test and no way back.
 */
export function unbindImage(root, characterId, opts) {
  const { imageId, ifMatchRev, now = defaultNow } = opts;
  const out = mutateCharacter(
    root,
    characterId,
    (draft) => {
      const at = draft.identity.references.findIndex((b) => b.imageId === imageId);
      // NOT-BOUND (`removed: false`) and BOUND-AND-DROPPED (`removed: true`) stay two distinct
      // answers. Idempotence means the second call does not throw; it does not mean the caller
      // is told the same thing either way.
      // NOTHING CHANGED, so nothing is written: `noChange` skips the write and the reindex and
      // leaves `rev` where it was. Bumping the revision on a no-op would collapse "nothing
      // happened" into "something happened" at the one value concurrent clients compare with
      // ifMatchRev — and a re-run delete cascade, which re-unbinds every subject it already
      // finished, would break every open client's ifMatchRev on each pass.
      if (at === -1) return noChange({ removed: false, invalidated: [] });
      draft.identity.references.splice(at, 1);
      if (draft.identity.referenceImageId !== imageId) return { removed: true, invalidated: [] };
      const before = { referenceImageId: draft.identity.referenceImageId };
      draft.identity.referenceImageId = null;
      draft.render.palette.refImageId = null;
      draft.registration.anchorRefImageId = null;
      return {
        removed: true,
        // The existing repoint path with null as the destination. No new trigger is invented.
        invalidated: referenceInvalidation({ before, after: { referenceImageId: null } })
          .invalidates,
      };
    },
    { ifMatchRev, now },
  );
  return {
    rev: out.rev,
    removed: out.result.removed,
    referenceImageId: out.spriteSet.identity.referenceImageId,
    invalidated: out.result.invalidated,
  };
}

/**
 * The bindings, each joined to its image record. `read` is injectable in the house deps idiom so
 * the join's fail-soft branch is testable: a record that is NOT IN THE COLLECTION yields
 * `image: null` rather than making a whole subject unreadable. That branch should be unreachable
 * — the delete cascade unbinds before it removes — and it is written fail-soft precisely so a bug
 * in that ordering degrades one tile in the UI instead of the page.
 *
 * ONLY `NOT_FOUND` is softened, and that is the whole point. An unreadable or torn collection is
 * a different fact from a collection of missing images: swallowing it would paint every tile as
 * "deleted" and hide the failure behind a page that merely looks empty. BAD_ID, BAD_FIELD,
 * EACCES and anything else propagate.
 */
export function listBindings(root, characterId, deps = {}) {
  const { read = readImage } = deps;
  const doc = readCharacter(root, characterId);
  return {
    rev: doc.rev,
    referenceImageId: doc.identity.referenceImageId,
    references: doc.identity.references.map((b) => {
      // ASYMMETRY, NAMED: `listImages` next door degrades PER RECORD and keeps the collection
      // listable; this degrades per record ONLY for a record that is not there. A malformed
      // STORED binding id (`i-0012`) escapes as BAD_ID and makes the whole subject unlistable,
      // and that is the deliberate opposite resolution. The collection's items are written by the
      // store and one bad one must not cost availability of every other; a subject's bindings are
      // ITS OWN small, store-written list, so a malformed entry in it is corruption of this
      // document — reporting it is the only way an operator learns the document needs repair,
      // and hiding it would let a subject quietly lose a reference.
      let image = null;
      try {
        image = read(root, b.imageId);
      } catch (e) {
        if (e?.code !== "NOT_FOUND") throw e;
        image = null;
      }
      return { ...b, image };
    }),
  };
}
