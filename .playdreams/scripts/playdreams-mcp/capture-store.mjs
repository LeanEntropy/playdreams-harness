// Where the studio's Phase 3 captures live (plan "Cache paths"): studio_screenshot, art_test_play and
// art_test_overlay PNGs under .playdreams/var/screenshots/studio/ (24 h sweep), and the Chrome
// profile of one full-page capture under .playdreams/var/tmp/studio-chrome/<id>/ (removed when the
// capture ends, swept at host start). Both are gitignored and inside the project; every written path
// is containment-checked. A PNG from the page is validated (signature, size, dimensions) first.
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TMP_DIR, VAR_DIR } from "../paths.mjs";
import { assertContained } from "../sprite-studio-ids.mjs";
import { studioRunRoot } from "../sprite-studio-paths.mjs";

export const SHOTS_REL = `${VAR_DIR}/screenshots/studio`;
export const CHROME_REL = `${TMP_DIR}/studio-chrome`;
export const SHOT_MAX_AGE_MS = 24 * 3600 * 1000;
export const MAX_PNG_BYTES = 8 * 1024 * 1024;
export const MAX_PNG_DIM = 16384;
export const SHOT_KINDS = ["viewport", "stage", "element", "full", "play", "overlay"];
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

/** captureDirs(root) → { home, shots, chrome }: absolute, inside the studio home of `root`. */
export function captureDirs(root) {
  const home = studioRunRoot(root);
  return {
    home,
    shots: assertContained(home, join(home, SHOTS_REL)),
    chrome: assertContained(home, join(home, CHROME_REL)),
  };
}

/** null when `buf` is a plausible PNG (signature, IHDR, bounded size and dimensions), else why not. */
export function pngProblem(buf) {
  if (!Buffer.isBuffer(buf)) return "not a byte buffer";
  if (buf.length > MAX_PNG_BYTES) return `the PNG is larger than ${MAX_PNG_BYTES} bytes`;
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) return "no PNG signature";
  if (buf.toString("latin1", 12, 16) !== "IHDR") return "no IHDR chunk";
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w < 1 || h < 1 || w > MAX_PNG_DIM || h > MAX_PNG_DIM) return `bad dimensions ${w}x${h}`;
  return null;
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** writeShot(root, kind, buf) → { pngPath, width, height, bytes }. Throws BAD_KIND / BAD_PNG. */
export function writeShot(root, kind, buf) {
  if (!SHOT_KINDS.includes(kind)) throw fail(400, "BAD_KIND", "unknown capture kind");
  const problem = pngProblem(buf);
  if (problem) throw fail(400, "BAD_PNG", problem);
  const { home, shots } = captureDirs(root);
  mkdirSync(shots, { recursive: true });
  const name = `${kind}-${stamp()}-${randomBytes(3).toString("hex")}.png`;
  const pngPath = assertContained(home, join(shots, name));
  writeFileSync(pngPath, buf);
  return {
    pngPath,
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length,
  };
}

/** A fresh Chrome profile dir for one full-page capture: .playdreams/var/tmp/studio-chrome/. */
export function chromeProfileRoot(root) {
  const { chrome } = captureDirs(root);
  mkdirSync(chrome, { recursive: true });
  return chrome;
}

const list = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** The host-start sweep: shots older than 24 h, and every Chrome profile left by a dead capture. */
export function sweepStudioCaptures(root, { now = Date.now(), maxAgeMs = SHOT_MAX_AGE_MS } = {}) {
  const { shots, chrome } = captureDirs(root);
  let nShots = 0;
  let nProfiles = 0;
  for (const f of list(shots)) {
    const p = join(shots, f);
    try {
      if (f.endsWith(".png") && now - statSync(p).mtimeMs > maxAgeMs) {
        rmSync(p, { force: true });
        nShots++;
      }
    } catch {}
  }
  for (const d of list(chrome)) {
    try {
      rmSync(join(chrome, d), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      nProfiles++;
    } catch {}
  }
  return { shots: nShots, profiles: nProfiles };
}
