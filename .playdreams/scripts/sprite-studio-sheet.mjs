// The engine-neutral export: ONE sheet PNG and ONE `sprite-studio-neutral` metadata JSON per action,
// packed by jen-frames-atlas.mjs's packSheet. It exists only for an approved clean take and a saved
// selection; it records the normalized and sheet recipe links stageOf() reads; and a neutral file
// is never written partially. Every engine emitter reads this pair and nothing else.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packSheet } from "./jen-frames-atlas.mjs";
import { pingPongOrder } from "./jen-frames-register.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { normalizeAction, resolveSharedCanvas } from "./sprite-studio-canvas.mjs";
import {
  afterLive,
  checkoutOf,
  mutateFor,
  sheetFiles,
  viewCheckout,
} from "./sprite-studio-checkout-state.mjs";
import { cleanDirOf } from "./sprite-studio-clean-sets.mjs";
import { writeFileAtomic, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { matteReviewOf } from "./sprite-studio-matte.mjs";
import { sheetUrl } from "./sprite-studio-media.mjs";
import {
  assertCompleteSheet,
  NEUTRAL_FORMAT,
  NEUTRAL_FORMAT_VERSION,
  REQUIRED_FIELDS,
} from "./sprite-studio-neutral.mjs";
import { pivotOf } from "./sprite-studio-normalize.mjs";
import { frameLeaf, paths } from "./sprite-studio-paths.mjs";
import { hashRecipe, normalizedRecipe, sheetRecipe } from "./sprite-studio-recipes.mjs";
import { readSelection } from "./sprite-studio-selection.mjs";
import { findAction, readTakeRecord } from "./sprite-studio-takes.mjs";

// The neutral-format schema is owned by ./sprite-studio-neutral.mjs; re-exported so callers and tests
// that reach for the field list or the validator through this module keep working.
export { assertCompleteSheet, REQUIRED_FIELDS };

export const SHEET_DEFAULTS = Object.freeze({ padding: 2, extrude: 1, maxColumns: 0 });
export const SHEET_EMITTER_VERSION = 1;
const LIMITS = Object.freeze({ padding: 16, extrude: 8, maxColumns: 64 });

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export function sheetOptions(input = {}) {
  const out = {};
  for (const key of ["padding", "extrude", "maxColumns"]) {
    // `??` would treat an EXPLICIT null the same as absent; only a truly absent field defaults, an
    // explicit null (or any non-integer) is a BAD_FIELD the caller must fix.
    const v = input[key] === undefined ? SHEET_DEFAULTS[key] : input[key];
    if (!Number.isInteger(v) || v < 0 || v > LIMITS[key])
      throw new StoreError("BAD_FIELD", `${key} must be a whole number from 0 to ${LIMITS[key]}`);
    out[key] = v;
  }
  return out;
}

function prerequisites(root, characterId, actionId, doc) {
  const action = findAction(doc, actionId);
  const review = matteReviewOf(action);
  if (!review)
    throw new StoreError(
      "MATTE_UNREVIEWED",
      "approve this take's clean frames before building a sheet",
    );
  const selection = readSelection(root, { characterId, actionId, spriteSet: doc });
  if (!selection)
    throw new StoreError("STALE_DEPENDENCY", "there is no saved selection; save one first");
  if (selection.stale)
    throw new StoreError(
      "STALE_DEPENDENCY",
      "the saved selection was made on an older take; pick and save again",
    );
  return { action, review, selection };
}

export function buildSheet(
  root,
  { characterId, actionId, options, ifMatchRev, now = () => new Date().toISOString(), target },
) {
  const opts = sheetOptions(options);
  if (ifMatchRev == null)
    throw new StoreError("BAD_FIELD", "building a sheet needs If-Match: <rev>");
  const p = paths(root);
  // Built from `target`'s selection state into its own sheet files (§9.6); absent or w-main is today's.
  const out = mutateFor(
    root,
    characterId,
    actionId,
    checkoutOf(root, target),
    (draft) => {
      const { action, review, selection } = prerequisites(root, characterId, actionId, draft);
      // The checkout's own clean set when its pointer names one (sprite-studio-clean-sets.mjs).
      const clean = action.artifacts?.clean;
      const cleanDir = cleanDirOf(root, characterId, actionId, selection.takeId, clean);
      const unique = [...new Set(selection.frames)];
      const cells = unique.map((n) => decodePng(readFileSync(join(cleanDir, frameLeaf(n)))));
      // §5.9: resolve the character's ONE shared canvas (from the anchor action) and bake this action
      // onto it — scaled by body-height ratio, translated to the shared anchor. The anchor onto its own
      // canvas is the identity case (byte-identical output).
      const shared = resolveSharedCanvas(draft, actionId, { cells, takeId: selection.takeId });
      const canvas = shared.sharedCanvas;
      const normalized = normalizeAction({
        cells,
        sharedCanvas: canvas,
        sourceFrames: unique,
        registrationOverride: action.registrationOverride ?? null,
        registrationFrame: action.registrationFrame ?? null,
      });
      const base = selection.frames.map((n) => unique.indexOf(n));
      const legs = selection.pingpong ? pingPongOrder(base.length) : base.map((_, i) => i);
      const order = legs.map((i) => base[i]);
      // Per-position durations follow the play order (the reverse leg reuses its position's duration);
      // absent on the selection, absent on the sheet, so an untimed sheet is byte-identical.
      const timing = Array.isArray(selection.durationsMs)
        ? { durationsMs: legs.map((i) => selection.durationsMs[i]) }
        : {};
      const loop = action.kind !== "one-shot";
      const packed = packSheet(normalized.cells, {
        name: actionId,
        fps: selection.fps,
        loop,
        ...opts,
      });
      // The atlas contract's own `version` names the atlas format; the neutral file carries `format` instead.
      const { version: _atlasVersion, ...contractFields } = packed.contract;
      const png = encodePng(packed.sheet);
      const canvasHash = hashRecipe(canvas);
      // The anchor names the CHARACTER's anchor action (shared across all actions), not this one — so
      // every action of a character carries the same anchorHash and the same baked registration.
      const anchorHash = hashRecipe({ anchorAction: shared.anchorActionId, canvasHash });
      const normalizedHash = hashRecipe(
        normalizedRecipe({
          selectionHash: selection.recipeHash,
          canvasRecipe: canvasHash,
          anchorHash,
          registrationOverride: action.registrationOverride ?? null,
          registrationFrame: action.registrationFrame ?? null,
        }),
      );
      const recipeHash = hashRecipe({
        ...sheetRecipe({
          normalizedHash,
          maxColumns: opts.maxColumns,
          padding: opts.padding,
          sheetEmitterVersion: SHEET_EMITTER_VERSION,
        }),
        extrude: opts.extrude,
        fps: selection.fps,
        order,
      });
      const record = readTakeRecord(root, characterId, actionId, selection.takeId);
      // §4.6: source FPS is MEASURED, never the user's playback fps. If the take carries no measured
      // rate, fail closed rather than fabricate provenance from the selection's playback fps.
      const sourceFps = record?.sourceFps;
      if (!(Number.isFinite(sourceFps) && sourceFps > 0))
        throw new StoreError(
          "STALE_DEPENDENCY",
          "this take has no measured source frame rate; re-import the clip so the sheet can record it",
        );
      const meta = assertCompleteSheet({
        ...contractFields,
        format: NEUTRAL_FORMAT,
        formatVersion: NEUTRAL_FORMAT_VERSION,
        pivot: pivotOf(canvas),
        characterId,
        actionId,
        kind: action.kind,
        canvas: {
          width: canvas.width,
          height: canvas.height,
          anchorType: canvas.anchorType,
          anchorX: canvas.anchorX,
          anchorY: canvas.anchorY,
        },
        pixelsPerUnit: canvas.bodyHeightPx,
        page: {
          image: `${actionId}.png`,
          sha256: sha256(png),
          width: packed.sheet.width,
          height: packed.sheet.height,
        },
        frames: packed.rects.map((r, i) => ({ index: i, sourceFrame: unique[i], ...r })),
        order,
        sourceFps,
        // The cadence step and the named events come straight from the saved selection (the neutral
        // contract validates both). An event's `pos` indexes the FORWARD order, which the sheet's
        // `order` preserves as its first N positions (ping-pong only appends the reverse leg after),
        // so the position carries through unchanged and still indexes a real play-order slot.
        stride: selection.stride ?? 1,
        pingpong: selection.pingpong,
        events: selection.events ?? [],
        ...timing,
        registration: {
          baked: true,
          recipeVersion: canvas.recipeVersion,
          anchorAction: shared.anchorActionId,
          anchorHash,
        },
        texture: {
          filter: "nearest",
          mipmaps: false,
          padding: opts.padding,
          extrude: opts.extrude,
        },
        provenance: {
          providerId: null,
          modelId: null,
          takeId: selection.takeId,
          promptSha256: null,
          generatedAt: null,
          matteVerdict: review.verdict,
        },
        fingerprint: recipeHash,
        source: "sprite-studio",
      });
      // Inside the transaction, after the revision check: a stale tab never overwrites the files.
      // A linked checkout writes them after the commit's liveness check (afterLive).
      const files = sheetFiles(root, characterId, actionId, viewCheckout(draft));
      afterLive(draft, () => {
        writeFileAtomic(files.image, png, p.tmp);
        writeJsonAtomic(files.meta, meta, p.tmp);
      });
      action.artifacts = {
        ...action.artifacts,
        normalized: {
          recipeHash: normalizedHash,
          dependsOn: selection.recipeHash,
          canvasRecipe: canvasHash,
          // Recorded so readSheet detects an edit to either (§5.9: it invalidates THIS action's sheet).
          registrationOverride: action.registrationOverride ?? null,
          registrationFrame: action.registrationFrame ?? null,
        },
        sheet: {
          recipeHash,
          dependsOn: normalizedHash,
          png: `actions/${actionId}/${actionId}.png`,
          json: `actions/${actionId}/${actionId}.neutral.json`,
          imageSha256: meta.page.sha256,
          fps: selection.fps,
        },
      };
      // Persist the canonical canvas the moment the anchor action is packed: it is the character's
      // shared canvas every later action normalizes onto (§5.9). A non-anchor freezes this canvas'
      // hash into its normalized.canvasRecipe; readSheet recomputes it from the CURRENT doc.canvas, so
      // re-packing the anchor onto a different canvas reads the dependent actions stale (they rebuild).
      if (shared.isAnchor) {
        draft.canvas = shared.docCanvas;
        draft.registration = shared.docRegistration;
      }
      return meta;
    },
    { ifMatchRev, now, target },
  );
  const checkoutId = checkoutOf(root, target) ?? undefined;
  return {
    rev: out.rev,
    sheet: out.result,
    imageUrl: `${sheetUrl({ characterId, actionId, checkoutId })}?v=${out.result.page.sha256.slice(0, 12)}`,
  };
}

// The reader lives in its own module (size cap); re-exported so every existing importer of
// readSheet/readHalf/ABSENT from this file keeps working unchanged.
export { ABSENT, readHalf, readSheet } from "./sprite-studio-sheet-read.mjs";
