// The `sprite-studio-neutral` format: the versioned PNG+JSON contract every engine emitter reads and
// nothing else. This module owns the schema — the field list, the STRUCTURAL validator, and the strict
// reader — so both the writer (sprite-studio-sheet.mjs) and Task 5's engine adapters trust one gate.
// A partial or malformed neutral file is rejected here; a stored file that will not read is corruption,
// never a silent stale or absent.
import { StoreError } from "./sprite-studio-ids.mjs";

export const NEUTRAL_FORMAT = "sprite-studio-neutral";
export const NEUTRAL_FORMAT_VERSION = 1;
// The `.sheet.json` version-2 contract (spec §4.6). It carries the SAME body fields as the format-1
// neutral file; only the version discriminator differs — `{ format, formatVersion }` becomes
// `{ version: 2 }`. Both shapes read through ONE reader (parseSheetMeta); an unknown discriminator
// fails closed with UNSUPPORTED_SHEET_VERSION, never a best-effort read.
export const SHEET_VERSION = 2;

// The fields both shapes share, under identical names. The version discriminator (format/formatVersion
// for format-1, version for version-2) is checked separately by sheetVersionOf and is NOT in this list.
export const BODY_FIELDS = [
  "name",
  "sheet",
  "frameCount",
  "columns",
  "rows",
  "cellWidth",
  "cellHeight",
  "sheetWidth",
  "sheetHeight",
  "fps",
  "loop",
  "pivot",
  "characterId",
  "actionId",
  "kind",
  "canvas",
  "pixelsPerUnit",
  "page",
  "frames",
  "order",
  "sourceFps",
  "stride",
  "pingpong",
  "events",
  "registration",
  "texture",
  "provenance",
  "fingerprint",
  "source",
];

// The format-1 file's full required-field set: the shared body plus its version discriminator. Kept
// under this name because callers and tests import it to check a freshly-built format-1 sheet.
export const REQUIRED_FIELDS = ["format", "formatVersion", ...BODY_FIELDS];

// Classify a sheet object by its version discriminator, or fail closed. A `version` field claims the
// versioned contract and MUST be exactly SHEET_VERSION; otherwise a `format` field claims the neutral
// family and its `formatVersion` MUST be exactly NEUTRAL_FORMAT_VERSION. Neither present, or either
// carrying an unrecognised number, is an UNKNOWN sheet — UNSUPPORTED_SHEET_VERSION, never coerced.
export function sheetVersionOf(meta) {
  if (meta?.version !== undefined) {
    if (meta.version === SHEET_VERSION) return "version-2";
    throw new StoreError(
      "UNSUPPORTED_SHEET_VERSION",
      `sheet version ${meta.version} is not supported (this build reads version ${SHEET_VERSION})`,
    );
  }
  if (meta?.format === NEUTRAL_FORMAT) {
    if (meta.formatVersion === NEUTRAL_FORMAT_VERSION) return "format-1";
    throw new StoreError(
      "UNSUPPORTED_SHEET_VERSION",
      `${NEUTRAL_FORMAT} formatVersion ${meta.formatVersion} is not supported (this build reads v${NEUTRAL_FORMAT_VERSION})`,
    );
  }
  throw new StoreError(
    "UNSUPPORTED_SHEET_VERSION",
    "the sheet declares neither a known format nor a known version",
  );
}

const isStr = (v) => typeof v === "string" && v.length > 0;
const isNat = (v) => Number.isInteger(v) && v >= 0;
const isPosNum = (v) => Number.isFinite(v) && v > 0;
// The stored image name becomes a FILENAME under the game directory (Task 5's placer). A bare leaf —
// letters, digits, `_`, `-` and a `.png` suffix, no separator, no `..` — is the only shape that cannot
// escape its directory. A corrupt neutral file naming "../../project.godot" is refused HERE, before any
// emitter turns it into a path.
const SAFE_LEAF = /^[A-Za-z0-9_-]+\.png$/;
// An event name is an engine-portable label: 1–64 chars of letters, digits, `_` or `-`, so it lands
// unescaped in a Godot metadata string, a Unity AnimationEvent functionName and a Phaser events entry.
export const EVENT_NAME = /^[A-Za-z0-9_-]{1,64}$/;

// Reject a partial OR structurally-invalid neutral object: top-level presence, every nested shape and
// type, and — the one an emitter would crash on — that every `order` entry indexes a real cell in the
// unique `frames` table. Throws BAD_FIELD; the strict reader below re-wraps that as corruption.
export function assertCompleteSheet(meta) {
  const bad = (m) => {
    throw new StoreError("BAD_FIELD", `neutral sheet invalid: ${m}`);
  };
  if (!meta || typeof meta !== "object") bad("not an object");
  // The version discriminator is validated FIRST: an unknown format/version fails closed with
  // UNSUPPORTED_SHEET_VERSION (thrown here), never a BAD_FIELD and never a coerced read. Both known
  // shapes then share every body check below — the field names are identical across the two versions.
  sheetVersionOf(meta);
  const missing = BODY_FIELDS.filter((f) => meta[f] === undefined);
  if (missing.length) bad(`missing ${missing.join(", ")}`);
  for (const k of ["name", "sheet", "characterId", "actionId", "kind", "source", "fingerprint"])
    if (!isStr(meta[k])) bad(`${k} must be a non-empty string`);
  for (const k of [
    "frameCount",
    "columns",
    "rows",
    "cellWidth",
    "cellHeight",
    "sheetWidth",
    "sheetHeight",
    "fps",
    "stride",
    "pixelsPerUnit",
  ])
    if (!isNat(meta[k])) bad(`${k} must be a non-negative integer`);
  if (!isPosNum(meta.sourceFps)) bad("sourceFps must be a positive number");
  if (typeof meta.loop !== "boolean" || typeof meta.pingpong !== "boolean")
    bad("loop and pingpong must be booleans");
  if (!meta.pivot || !Number.isFinite(meta.pivot.x) || !Number.isFinite(meta.pivot.y))
    bad("pivot must be { x, y } numbers");
  const c = meta.canvas;
  if (
    !c ||
    !isStr(c.anchorType) ||
    ![c.width, c.height, c.anchorX, c.anchorY].every(Number.isInteger)
  )
    bad("canvas is malformed");
  const pg = meta.page;
  if (!pg || !isStr(pg.image) || !isStr(pg.sha256) || !isNat(pg.width) || !isNat(pg.height))
    bad("page is malformed");
  // The image name must be a safe leaf AND the one this action owns — a stored file cannot smuggle a
  // separator, a traversal, or another action's filename past the reader into a placement path.
  if (!SAFE_LEAF.test(pg.image) || pg.image !== `${meta.actionId}.png`)
    bad(`page.image must be the safe leaf "${meta.actionId}.png" with no path separators`);
  // Same export-path symmetry for name: emitters derive a filename (phaser atlasLeaf) and a regex
  // (godot tresFrameCount) from meta.name, so it must equal the action's own id — the value packSheet
  // always packs it with — never a divergent free string that could steer a placed path.
  if (meta.name !== meta.actionId)
    bad(`name "${meta.name}" must equal actionId "${meta.actionId}"`);
  // The page IS the sheet image, so its stored dimensions must equal the sheet's — a disagreement means
  // one of the two is wrong and every frame rect below is measured against a lie.
  if (pg.width !== meta.sheetWidth || pg.height !== meta.sheetHeight)
    bad("page dimensions must equal the sheet dimensions");
  const t = meta.texture;
  if (
    !t ||
    !isStr(t.filter) ||
    typeof t.mipmaps !== "boolean" ||
    !isNat(t.padding) ||
    !isNat(t.extrude)
  )
    bad("texture is malformed");
  const r = meta.registration;
  if (
    !r ||
    typeof r.baked !== "boolean" ||
    !isNat(r.recipeVersion) ||
    !isStr(r.anchorAction) ||
    !isStr(r.anchorHash)
  )
    bad("registration is malformed");
  if (
    !meta.provenance ||
    typeof meta.provenance !== "object" ||
    !isStr(meta.provenance.matteVerdict)
  )
    bad("provenance is malformed");
  if (!Array.isArray(meta.events)) bad("events must be an array");
  if (!Array.isArray(meta.frames) || meta.frames.length !== meta.frameCount)
    bad("frames must be a table of frameCount cells");
  meta.frames.forEach((f, i) => {
    if (
      !f ||
      f.index !== i ||
      ![f.sourceFrame, f.x, f.y, f.w, f.h].every(Number.isInteger) ||
      f.w <= 0 ||
      f.h <= 0
    )
      bad(`frame ${i} is malformed`);
    // The rect must lie WITHIN the page — an atlas region that runs off the sheet samples garbage.
    if (f.x < 0 || f.y < 0 || f.x + f.w > meta.sheetWidth || f.y + f.h > meta.sheetHeight)
      bad(`frame ${i} rect leaves the page`);
  });
  if (!Array.isArray(meta.order) || meta.order.length === 0) bad("order must be a non-empty array");
  for (const o of meta.order)
    if (!Number.isInteger(o) || o < 0 || o >= meta.frames.length)
      bad(`order entry ${o} does not index a cell`);
  // Every event binds a name to a POSITION in the play order. A missing/bad name, a bad shape, or a
  // position OUTSIDE the order is rejected here — never clamped — so no adapter downstream trusts an
  // event that points past the animation it is carried on. (order is validated just above.)
  for (const ev of meta.events) {
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) bad("each event must be an object");
    if (!isStr(ev.name) || !EVENT_NAME.test(ev.name))
      bad("an event name must be 1-64 chars of letters, digits, _ or -");
    if (!Number.isInteger(ev.pos) || ev.pos < 0 || ev.pos >= meta.order.length)
      bad(`event "${ev.name}" is bound to position ${ev.pos}, outside the play order`);
  }
  return meta;
}

// Parse and STRICTLY validate an already-read neutral file body. The CALLER owns reading the bytes and
// classifying the I/O error (ENOENT = genuinely absent; anything else = unreadable = corruption); by the
// time the body reaches here it exists, so any parse/format/version/structure failure is CORRUPTION and
// throws BAD_SHEET — never a null the caller could mistake for "no sheet", never a silent stale.
export function parseSheetMeta(raw) {
  let meta;
  try {
    meta = JSON.parse(raw);
  } catch {
    throw new StoreError("BAD_SHEET", "the sheet metadata could not be parsed");
  }
  try {
    return assertCompleteSheet(meta);
  } catch (e) {
    // Three distinct outcomes stay distinct: an UNKNOWN version fails closed as-is (not corruption),
    // a valid-JSON-but-structurally-broken body of a KNOWN version is corruption (BAD_SHEET).
    if (e.code === "UNSUPPORTED_SHEET_VERSION") throw e;
    throw new StoreError("BAD_SHEET", `the stored sheet is structurally invalid: ${e.message}`);
  }
}

// Spec §4.6: the PURE, one-directional migration from a sprite-studio-neutral FORMAT-1 object to a
// `.sheet.json` VERSION-2 object. The body fields are carried through unchanged (same names);
// `format`/`formatVersion` are dropped in favour of `version: 2`. The cross-action canvas and
// registration are whatever the input already holds — a format-1 file built after the §5.9
// normalization already carries the shared values, an older one keeps its own; this is a format
// transform, never a re-bake. It runs ONLY via the store's explicit `upgrade-sheet` verb, NEVER on
// read. The INPUT is validated as a complete format-1 sheet and the OUTPUT as a complete version-2
// sheet, so a partial input, an unknown shape, or an already-migrated file is refused, not mangled.
export function upgradeNeutralSheet(meta) {
  const shape = sheetVersionOf(meta);
  if (shape !== "format-1")
    throw new StoreError(
      "BAD_FIELD",
      `upgrade-sheet expects a ${NEUTRAL_FORMAT} format-1 sheet, got a ${shape} sheet`,
    );
  assertCompleteSheet(meta);
  const { format: _f, formatVersion: _fv, ...body } = meta;
  return assertCompleteSheet({ version: SHEET_VERSION, ...body });
}
