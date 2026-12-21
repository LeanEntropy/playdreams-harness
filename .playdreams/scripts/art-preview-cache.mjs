// Content-keyed preview (thumbnail) cache, shared by every checkout of one repository.
//
//   previewKey(sha256, deps, size) -> sha256 of the image hash, the sorted dependency hashes that
//     affect the preview (set members for a set card; [] for a single image) and the pixel size.
//     Rels are not part of the key: identical content anywhere is one entry.
//   previewFor(home, { root, rel, sha256, deps, size }, { fsLike, now, capBytes })
//     -> { path, mime: "image/png" } | { raw: true }
//     Verifies the file at root/rel still hashes to sha256 (else throws code CHANGED), then serves
//     <home>/.playdreams/var/art/previews/<key>.png, making it on a miss with png-codec decode, a
//     box-filter downscale (longest side = size) and encode. A PNG the codec rejects, every
//     non-PNG format, and an image already within `size` answer { raw: true }: serve the
//     verified version bytes.
//   writePreviewEntry(home, name, bytes, { fsLike, now, capBytes }) -> { path, mime }: the one
//     entry writer and cap, shared with video posters (art-video-poster.mjs).
// Entries are written temp + rename in the same directory, touched (mtime) on every hit, and the
// cache is capped (200 MB default): the least recently accessed entries go first. An entry names
// content, never a checkout, so removing a worktree never removes an entry.
import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { decodePng, encodePng } from "./png-codec.mjs";

export const PREVIEW_CAP_BYTES = 200 * 1024 * 1024;
export const MAX_PREVIEW_SIZE = 4096;
const MIME = "image/png";
const HEX64 = /^[0-9a-f]{64}$/;

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export const previewDir = (home) => join(home, ".playdreams", "var", "art", "previews");

export function previewKey(imageSha256, deps = [], size) {
  const hashes = (deps ?? []).map((d) => String(typeof d === "string" ? d : d.sha256)).sort();
  return sha256(JSON.stringify([String(imageSha256), hashes, Number(size)]));
}

function changed(rel) {
  return Object.assign(new Error(`preview: ${rel} changed on disk`), { code: "CHANGED" });
}

/** Box-filter downscale of flat RGBA, alpha-weighted so transparent pixels add no colour. */
export function boxDownscale({ width: w, height: h, data }, dw, dh) {
  const out = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor((y * h) / dh);
    const y1 = Math.max(y0 + 1, Math.ceil(((y + 1) * h) / dh));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor((x * w) / dw);
      const x1 = Math.max(x0 + 1, Math.ceil(((x + 1) * w) / dw));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy++)
        for (let sx = x0; sx < x1; sx++) {
          const s = (sy * w + sx) * 4;
          const al = data[s + 3];
          r += data[s] * al;
          g += data[s + 1] * al;
          b += data[s + 2] * al;
          a += al;
          n++;
        }
      const d = (y * dw + x) * 4;
      if (a > 0) {
        out[d] = Math.round(r / a);
        out[d + 1] = Math.round(g / a);
        out[d + 2] = Math.round(b / a);
      }
      out[d + 3] = Math.round(a / n);
    }
  }
  return out;
}

/** Remove least recently accessed entries until the cache fits; never the one just made. */
function evict(dir, keepName, capBytes, fsLike) {
  let entries;
  try {
    entries = fsLike
      .readdirSync(dir)
      .filter((n) => n.endsWith(".png"))
      .map((n) => {
        try {
          const st = fsLike.statSync(join(dir, n));
          return { n, size: st.size, at: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return;
  }
  let total = entries.reduce((s, e) => s + e.size, 0);
  entries.sort((a, b) => a.at - b.at || (a.n < b.n ? -1 : 1));
  for (const e of entries) {
    if (total <= capBytes) break;
    if (e.n === keepName) continue;
    try {
      fsLike.rmSync(join(dir, e.n), { force: true });
      total -= e.size;
    } catch {}
  }
}

export function touchEntry(path, now, fsLike) {
  const t = new Date(now());
  try {
    fsLike.utimesSync(path, t, t);
  } catch {}
}

export function previewFor(home, { root, rel, sha256: want, deps = [], size }, opts = {}) {
  const { fsLike = nodeFs, now = Date.now, capBytes = PREVIEW_CAP_BYTES } = opts;
  if (!Number.isInteger(size) || size < 1 || size > MAX_PREVIEW_SIZE)
    throw new Error(`preview: size must be an integer 1..${MAX_PREVIEW_SIZE}`);
  if (typeof want !== "string" || !HEX64.test(want))
    throw new Error("preview: sha256 must be 64 lower-case hex");
  const dir = previewDir(home);
  const name = `${previewKey(want, deps, size)}.png`;
  const path = join(dir, name);
  if (fsLike.existsSync(path)) {
    touchEntry(path, now, fsLike);
    return { path, mime: MIME };
  }
  const bytes = fsLike.readFileSync(join(root, rel));
  if (sha256(bytes) !== want) throw changed(rel);
  let img;
  try {
    img = decodePng(bytes);
  } catch {
    return { raw: true };
  }
  const scale = size / Math.max(img.width, img.height);
  if (scale >= 1) return { raw: true };
  const dw = Math.max(1, Math.round(img.width * scale));
  const dh = Math.max(1, Math.round(img.height * scale));
  const png = encodePng({ width: dw, height: dh, data: boxDownscale(img, dw, dh) });
  return writePreviewEntry(home, name, png, { fsLike, now, capBytes });
}

/** Store one cache entry (temp + rename), touch it and apply the cap. Shared with video posters. */
export function writePreviewEntry(home, name, bytes, opts = {}) {
  const { fsLike = nodeFs, now = Date.now, capBytes = PREVIEW_CAP_BYTES } = opts;
  const dir = previewDir(home);
  const path = join(dir, name);
  fsLike.mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${name}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`);
  try {
    fsLike.writeFileSync(tmp, bytes);
    fsLike.renameSync(tmp, path);
  } catch (err) {
    try {
      fsLike.rmSync(tmp, { force: true });
    } catch {}
    // A concurrent maker won the rename (Windows refuses to replace an open file): same content.
    if (!fsLike.existsSync(path)) throw err;
  }
  touchEntry(path, now, fsLike);
  evict(dir, name, capBytes, fsLike);
  return { path, mime: MIME };
}
