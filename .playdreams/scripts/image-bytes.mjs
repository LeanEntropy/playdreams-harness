/**
 * image-bytes.mjs
 *
 * Image magic-byte sniffing and extension correction. Four functions over the first
 * twelve bytes of a buffer — no network, no provider, no config, no imports at all.
 *
 * Split out of jen-generate.mjs so a consumer that only needs to know "is this really
 * a PNG?" does not load the whole generation stack (cost ledger, prompt recipes, run
 * log, transparency rules) to answer it. jen-fetch-web.mjs is that consumer.
 *
 * Public API (pure):
 *   sniffImageFormat(bytes)      -> "png"|"jpeg"|"gif"|"webp"|null
 *   correctImagePath(path, fmt)  -> path with the extension the bytes actually warrant
 *
 * Side-effecting (writeFile injected, so it stays testable):
 *   writeImage(writeFile, outPath, bytes) -> Promise<{ path, format }>
 *
 * writeImage is exported because jen-generate.mjs calls it from four backend paths, not because it
 * is meant as general API. FMT_EXT stays module-private — it was private before the split, and
 * keeping it that way means this refactor invents no public surface anywhere.
 *
 * This module must keep importing nothing — that is the whole point of it existing.
 */

// RunComfy/FLUX returns JPEG bytes even when output_format:png is requested; writing those
// under a .png name makes Godot's loaders fail (ERR_FILE_CORRUPT). Detect the real format
// from magic bytes and write under the matching extension instead.
export function sniffImageFormat(bytes) {
  const b = bytes;
  if (!b || b.length < 4) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "gif";
  if (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  )
    return "webp";
  return null;
}

// Module-private, as it was in jen-generate.mjs. It is correctImagePath's lookup table, nothing
// outside needs it, and exporting a mutable object would let a consumer redefine what ".jpeg"
// means for every caller in the process.
const FMT_EXT = { png: ".png", jpeg: ".jpg", gif: ".gif", webp: ".webp" };

// Return outPath with the extension that matches the real format; no-op when it already
// agrees (or the format is unknown). .jpg and .jpeg both satisfy "jpeg".
export function correctImagePath(outPath, fmt) {
  const ext = FMT_EXT[fmt];
  if (!ext) return outPath;
  const m = String(outPath).match(/\.[^.\\/]+$/);
  const cur = m ? m[0].toLowerCase() : "";
  if (cur === ext || (fmt === "jpeg" && (cur === ".jpg" || cur === ".jpeg"))) return outPath;
  return m ? outPath.slice(0, outPath.length - m[0].length) + ext : outPath + ext;
}

// Sniff bytes, correct the extension, write, and report the path actually written.
export async function writeImage(writeFile, outPath, bytes) {
  const format = sniffImageFormat(bytes);
  const path = correctImagePath(outPath, format);
  await writeFile(path, bytes);
  return { path, format };
}

// Map a ref file's extension to its inline-data MIME type (google backend), defaulting to PNG.
export function mimeForExt(p) {
  return (
    {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".heic": "image/heic",
      ".heif": "image/heif",
    }[(p.match(/\.[^.]+$/)?.[0] || "").toLowerCase()] || "image/png"
  );
}
