// The store façade + CLI. An absolute path is accepted on exactly one operation
// (set-reference / importImageFile), which READS the file, validates it, re-encodes it to
// canonical PNG and writes the copy into the store-level image collection. The path itself is
// never stored and never leaves here.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { decodePng, encodePng } from "./png-codec.mjs";
import { allocateImageIds, putImage } from "./sprite-studio-collection.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { displayNameFrom, slugFrom } from "./sprite-studio-image-naming.mjs";
import { upgradeStoredSheets } from "./sprite-studio-migrate.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";
import { EXIT } from "./verdict.mjs";

export {
  addAction,
  listActions,
  PRESETS,
  setActionRegistration,
  setAnchorAction,
} from "./sprite-studio-actions.mjs";
export { upgradeStoredSheets } from "./sprite-studio-migrate.mjs";
export {
  bindReference,
  listBindings,
  setPrimaryReference,
  unbindImage,
} from "./sprite-studio-references.mjs";
export {
  createCharacter,
  initStore,
  mutateCharacter,
  readCharacter,
  readLibrary,
  reindex,
} from "./sprite-studio-store-core.mjs";

import {
  addAction,
  listActions,
  setActionRegistration,
  setAnchorAction,
} from "./sprite-studio-actions.mjs";
import { bindReference, listBindings, setPrimaryReference } from "./sprite-studio-references.mjs";
import { createCharacter, initStore, reindex } from "./sprite-studio-store-core.mjs";

export const MAX_DIM = 4096;
export const MAX_PIXELS = 16_777_216; // 4096 x 4096

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Read IHDR's width/height directly out of the file bytes, without inflating any pixel data.
// A compression bomb or a header that merely CLAIMS huge dimensions must be rejected before
// decodePng allocates width*height*4 bytes and does the actual inflate/unfilter work — not
// after. PNG layout is fixed: 8-byte signature, then a 4-byte chunk length, a 4-byte chunk
// type, then IHDR's 13-byte body (width u32 BE, height u32 BE, ...) starting at offset 16.
//
// Absent-signature returns null — that is genuinely "not a PNG", and the decode below is what
// says so. But a file that HAS the signature and does not carry IHDR at offset 12 is REFUSED,
// not waved through as "nothing claimed". Returning null there was a real bypass: decodePng used
// to find IHDR anywhere via `chunks.find`, so prepending a 13-byte tEXt chunk removed this check
// entirely while the decoder still read the oversized IHDR behind it — a 51ms refusal became
// 3883ms and 488MB on the same payload. decodePng now requires IHDR to be the first chunk (the
// PNG spec already did), so this fixed-offset read and the decoder can no longer disagree.
// Refusing is what makes that true; a second chunk-walker here would only re-create the drift.
export function peekClaimedDimensions(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buf.length < 24 || buf.toString("latin1", 12, 16) !== "IHDR")
    throw new StoreError("BAD_IMAGE", "a PNG must begin with its IHDR chunk");
  // The chunk length must be IHDR's fixed 13 bytes. Without this a SHORT IHDR lets the two reads
  // below run past its body into the next chunk's header and report nonsense dimensions (0 x
  // 10437248 in one probe). It cannot open a hole — a zero dimension makes the cap comparison
  // false and parseIhdr then refuses the file — but a cap must never be handed a number that came
  // from somewhere other than the field it claims to read.
  if (buf.readUInt32BE(8) !== 13)
    throw new StoreError("BAD_IMAGE", "a PNG IHDR chunk must be exactly 13 bytes");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const overCap = (w, h, maxDim, maxPixels) => w > maxDim || h > maxDim || w * h > maxPixels;

// The ONLY function in this subsystem that accepts an absolute filesystem path. `imagePath`
// is read once, size-checked against its HEADER-CLAIMED dimensions (cheap, before any
// decode), decoded, size-checked again against its DECODED dimensions (the header can lie),
// and re-encoded to a canonical PNG buffer; only that buffer (never imagePath) reaches
// putImage, so no absolute path can ever land in an image record, a sprite-set.json binding, an
// error the store keeps, or a log line the store writes.
export function importImageFile(root, opts, deps = {}) {
  const {
    imagePath,
    label = "",
    characterId = null,
    makePrimary = false,
    maxDim = MAX_DIM,
    maxPixels = MAX_PIXELS,
    ifMatchRev,
    now = () => new Date().toISOString(),
  } = opts;
  // The house injection idiom, so a caller's test can pin the ORDER of the checks below — that a
  // decoder is NOT reached when the header already exceeds the cap is the whole point of the peek.
  const {
    read = readFileSync,
    peek = peekClaimedDimensions,
    decode = decodePng,
    encode = encodePng,
    allocate = allocateImageIds,
    put = putImage,
    bind = bindReference,
  } = deps;
  let bytes;
  try {
    bytes = read(imagePath);
  } catch {
    // The caught message carries imagePath (an ENOENT/EACCES message names the file). This
    // function is reachable from an HTTP upload, so it must not hand a filesystem path back.
    throw new StoreError("BAD_IMAGE", "the supplied image could not be read");
  }
  const claimed = peek(bytes);
  if (claimed && overCap(claimed.width, claimed.height, maxDim, maxPixels))
    throw new StoreError(
      "IMAGE_TOO_LARGE",
      `${claimed.width}x${claimed.height} (declared) exceeds the cap (max ${maxDim}px per side, ${maxPixels} pixels total)`,
    );
  let decoded;
  try {
    decoded = decode(bytes);
  } catch (e) {
    throw new StoreError("BAD_IMAGE", `cannot decode the supplied image as PNG: ${e.message}`);
  }
  if (
    decoded.width > maxDim ||
    decoded.height > maxDim ||
    decoded.width * decoded.height > maxPixels
  )
    throw new StoreError(
      "IMAGE_TOO_LARGE",
      `${decoded.width}x${decoded.height} exceeds the cap (max ${maxDim}px per side, ${maxPixels} pixels total)`,
    );
  // Re-encode: no attacker-controlled container, EXIF payload or trailing polyglot survives.
  const canonical = encode({ width: decoded.width, height: decoded.height, data: decoded.data });
  const naming = { label, assetType: "upload" };
  const [imageId] = allocate(root, 1, { now }).imageIds;
  const { image } = put(root, {
    imageId,
    pngBytes: canonical,
    slug: slugFrom(naming),
    displayName: displayNameFrom(naming),
    source: "uploaded",
    w: decoded.width,
    h: decoded.height,
    generation: null,
    billing: { status: "not-charged", usd: 0, basis: "none" },
    now,
  });
  // Stored first, bound second — the same order commitImage uses, for the same reason.
  let bound = null;
  if (characterId != null) {
    bind(root, characterId, { imageId, label, makePrimary, ifMatchRev, now });
    bound = characterId;
  }
  return { imageId, image, bound };
}

function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    out[key] = next !== undefined && !next.startsWith("--") ? next : true;
    if (out[key] !== true) i++;
  }
  return out;
}

const need = (f, name) => {
  if (typeof f[name] !== "string") throw new StoreError("USAGE", `--${name} is required`);
  return f[name];
};

// Never throws: every failure — a bad verb, a missing flag, a StoreError from the store itself
// — resolves to a `{ ok: false, code, error }` payload the CLI entrypoint can turn into an exit
// code, so a caller (this file's own CLI, or the HTTP API in-process) never has to catch a
// stack trace to find out a request was malformed.
export function runStoreCli(argv, deps = {}) {
  const { repoRoot = process.cwd(), now, store: storeDeps = {} } = deps;
  let root;
  try {
    root = storeRoot(repoRoot);
    const f = flags(argv.slice(1));
    initStore(root, storeDeps);
    switch (argv[0]) {
      case "new":
        return {
          ok: true,
          character: createCharacter(
            root,
            { id: need(f, "id"), displayName: need(f, "name"), kind: f.kind ?? "character" },
            { now },
          ),
        };
      case "list-references":
        return { ok: true, ...listBindings(root, need(f, "id")) };
      case "set-primary-reference":
        return {
          ok: true,
          ...setPrimaryReference(root, need(f, "id"), { imageId: need(f, "image"), now }),
        };
      case "set-reference":
        return {
          ok: true,
          ...importImageFile(root, {
            characterId: need(f, "id"),
            imagePath: need(f, "image"),
            label: f.label === true ? "" : (f.label ?? ""),
            makePrimary: f.primary === true,
            now,
          }),
        };
      case "add-action":
        return {
          ok: true,
          ...addAction(root, need(f, "id"), {
            actionId: need(f, "action"),
            label: f.label === true ? need(f, "action") : (f.label ?? need(f, "action")),
            preset: f.preset === true ? undefined : f.preset,
            kind: f.kind ?? "loop",
            now,
          }),
        };
      case "list-actions":
        return { ok: true, actions: listActions(root, need(f, "id")) };
      case "set-registration": {
        const hasX = f["override-x"] !== undefined;
        const hasY = f["override-y"] !== undefined;
        if (hasX !== hasY)
          throw new StoreError("USAGE", "pass both --override-x and --override-y, or neither");
        let registrationOverride;
        if (f["no-override"] === true) registrationOverride = null;
        else if (hasX)
          registrationOverride = { x: Number(f["override-x"]), y: Number(f["override-y"]) };
        let registrationFrame;
        if (f["no-frame"] === true) registrationFrame = null;
        else if (f.frame !== undefined) registrationFrame = Number(f.frame);
        return {
          ok: true,
          ...setActionRegistration(root, need(f, "id"), {
            actionId: need(f, "action"),
            registrationOverride,
            registrationFrame,
            ifMatchRev: f["if-match"] !== undefined ? Number(f["if-match"]) : undefined,
            now,
          }),
        };
      }
      case "set-anchor":
        return {
          ok: true,
          ...setAnchorAction(root, need(f, "id"), {
            anchorAction: need(f, "action"),
            ifMatchRev: f["if-match"] !== undefined ? Number(f["if-match"]) : undefined,
            now,
          }),
        };
      case "upgrade-sheet":
        return {
          ok: true,
          ...upgradeStoredSheets(root, {
            characterId: need(f, "id"),
            actionId: typeof f.action === "string" ? f.action : undefined,
          }),
        };
      case "reindex":
        return { ok: true, library: reindex(root) };
      default:
        throw new StoreError("USAGE", `unknown verb "${argv[0] ?? ""}"`);
    }
  } catch (e) {
    if (e instanceof StoreError) return { ok: false, code: e.code, error: e.message };
    // A non-StoreError (a real bug, an unexpected I/O failure) still becomes a coded payload
    // rather than an uncaught stack trace reaching the CLI entrypoint or an in-process caller —
    // this surface must never crash its caller on a defect it didn't anticipate.
    return { ok: false, code: "INTERNAL", error: e?.message ?? String(e) };
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const out = runStoreCli(process.argv.slice(2));
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? EXIT.pass : out.code === "USAGE" ? EXIT.unverifiable : EXIT.fail);
}
