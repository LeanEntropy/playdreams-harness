// The sheet READER — split from the writer (sprite-studio-sheet.mjs) so each stays under the size cap.
// It classifies a stored sheet into exactly three outcomes and computes staleness from the dependency
// graph (spec §4.5) plus the §5.9 cross-action canvas edge. Every engine adapter reads through here.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { sharedCanvasFromDoc } from "./sprite-studio-canvas.mjs";
import { sheetFiles, viewCheckout, viewFor } from "./sprite-studio-checkout-state.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { matteReviewOf } from "./sprite-studio-matte.mjs";
import { parseSheetMeta } from "./sprite-studio-neutral.mjs";
import { hashRecipe } from "./sprite-studio-recipes.mjs";
import { readSelection } from "./sprite-studio-selection.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";
import { findAction } from "./sprite-studio-takes.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** A stored half that is genuinely absent (a plain ENOENT), distinct from one that read as empty. */
export const ABSENT = Symbol("sheet-half-absent");

// Read one stored half and classify the outcome BY ERRNO: a genuine ENOENT is ABSENT; ANY other read
// error (EACCES / EISDIR / ENOTDIR / EPERM / …) is an unreadable file and throws BAD_SHEET. The reader
// is injectable so the classification is unit-testable without POSIX permission bits. Never gate this on
// existsSync, which reports an inaccessible path as false and would collapse "unreadable" into "absent".
export function readHalf(path, encoding, read = readFileSync) {
  try {
    return read(path, encoding ?? undefined);
  } catch (e) {
    if (e.code === "ENOENT") return ABSENT;
    throw new StoreError("BAD_SHEET", `a stored sheet file could not be read (${e.code})`);
  }
}

/**
 * The action's sheet in exactly ONE of three outcomes — never collapsed:
 *   - null           genuinely absent: no pointer, or the meta/PNG file is not on disk.
 *   - { stale:true } present and readable but an input MOVED (recipe/fingerprint, image hash, fps,
 *                    selection, approval, the shared canvas, or a registration edit) — "rebuild".
 *   - throws BAD_SHEET  the file exists but is unreadable, not JSON, structurally invalid — corruption;
 *                    or UNSUPPORTED_SHEET_VERSION for an unknown format/version.
 */
export function readSheet(root, { characterId, actionId, spriteSet, checkoutId } = {}) {
  // A checkout's sheet is read against that checkout's selection state and files (§9.6).
  const doc = viewFor(root, spriteSet ?? readCharacter(root, characterId), checkoutId);
  const action = findAction(doc, actionId);
  const { normalized, sheet } = action.artifacts ?? {};
  if (!sheet || !normalized) return null;
  const files = sheetFiles(root, characterId, actionId, viewCheckout(doc));
  const metaPath = files.meta;
  const imagePath = files.image;
  // Both halves classify BY ERRNO through readHalf, never by existsSync (which also reports an
  // INACCESSIBLE path as false and would collapse "unreadable" into "absent").
  const raw = readHalf(metaPath, "utf8");
  if (raw === ABSENT) return null; // genuinely-absent JSON half
  const meta = parseSheetMeta(raw); // throws BAD_SHEET on bad JSON / bad format / partial / invalid
  const png = readHalf(imagePath, null);
  if (png === ABSENT) return null; // genuinely-absent PNG half
  const selection = readSelection(root, { characterId, actionId, spriteSet: doc });
  // §5.9 cross-action edge: the shared canvas is an INPUT to every action (the anchor's own, or the
  // character's for a non-anchor). Recompute its hash from the CURRENT doc.canvas and compare to the
  // frozen normalized.canvasRecipe — so re-packing the anchor onto a different canvas reads every
  // dependent action stale. A null (anchor never packed / canvas cleared by set-anchor) is a mismatch.
  const sc = sharedCanvasFromDoc(doc.canvas);
  const canvasHashNow = sc ? hashRecipe(sc) : null;
  const stale =
    meta.fingerprint !== sheet.recipeHash || // the recipe moved since this file was built
    normalized.canvasRecipe !== canvasHashNow || // the shared canvas moved (e.g. the anchor re-packed)
    sha256(png) !== meta.page.sha256 || // the image no longer matches its own metadata
    meta.page.sha256 !== sheet.imageSha256 || // the pointer moved
    !matteReviewOf(action) ||
    !selection ||
    selection.stale ||
    normalized.dependsOn !== selection.recipeHash ||
    sheet.dependsOn !== normalized.recipeHash ||
    sheet.fps !== selection.fps ||
    // §5.9: a per-action registration edit (override or frame) invalidates this sheet. Older artifacts
    // predate these fields; `?? null` reads an absent one as "no override", so a sheet built before this
    // existed and never edited stays fresh.
    JSON.stringify(normalized.registrationOverride ?? null) !==
      JSON.stringify(action.registrationOverride ?? null) ||
    (normalized.registrationFrame ?? null) !== (action.registrationFrame ?? null);
  return { meta, imagePath, stale };
}
