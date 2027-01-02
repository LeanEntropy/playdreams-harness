// Art registry media helpers: what counts as media, header-only probing (bytes, sha256,
// dimensions), repo-relative paths, and the read-time location class of a media path.
// Location is classified from config.gameDir + gameDirMode, the engine (web/Unity: only served
// folders are build, art-served-dirs.mjs) and the home's git facts (gitignored = excluded). Never stored.
// Classes: excluded | studio | screenshot (art-screenshot-tree.mjs) | marketing | build | wip.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { GIT_UNKNOWN, gitAllowOf, gitPaths } from "./art-git-paths.mjs";
import { DEFAULT_POLICY, excludedByPolicy, exclusionPolicy } from "./art-scan-policy.mjs";
import { screenshotTree } from "./art-screenshot-tree.mjs";
import { hasServedDirs, servedDirOf } from "./art-served-dirs.mjs";
import { inHarnessDevRepo } from "./lib/dev-repo.mjs";
import * as gdc from "./lib/game-dir-config.mjs";

export const MEDIA_EXT = {
  png: { kind: "image", mediaType: "image/png" },
  jpg: { kind: "image", mediaType: "image/jpeg" },
  jpeg: { kind: "image", mediaType: "image/jpeg" },
  webp: { kind: "image", mediaType: "image/webp" },
  gif: { kind: "image", mediaType: "image/gif" },
  svg: { kind: "image", mediaType: "image/svg+xml" },
  mp4: { kind: "video", mediaType: "video/mp4" },
  webm: { kind: "video", mediaType: "video/webm" },
  mov: { kind: "video", mediaType: "video/quicktime" },
  // A 3D model is never read whole on a request path: bytes go out through the stream ticket and
  // its facts come from art-model-meta.mjs (plan 2026-12-09 §6.1).
  glb: { kind: "model", mediaType: "model/gltf-binary" },
  gltf: { kind: "model", mediaType: "model/gltf+json" }, // its sidecars: art-model-sidecars.mjs
  fbx: { kind: "model", mediaType: "model/x-fbx" }, // view-only: counts are measured in the browser
};

// The media policy's fingerprint: every discovery cache (registry scan, checkout census, branch
// scan) carries it, so a newly recognised extension re-lists folders an older cache filtered out.
export const MEDIA_POLICY = createHash("sha256")
  .update(Object.keys(MEDIA_EXT).sort().join(","))
  .digest("hex")
  .slice(0, 12);

/** The media kind of a path ("image" | "video" | "model"), or null when it is not media. */
export const mediaKindOf = (p) => MEDIA_EXT[extOf(p)]?.kind ?? null;

function extOf(p) {
  const base = String(p).replace(/\\/g, "/").split("/").pop();
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

export function isMediaPath(p) {
  return Object.hasOwn(MEDIA_EXT, extOf(p));
}

function pngDims(b) {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString("latin1", 12, 16) !== "IHDR")
    return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

// Walk JPEG markers to the first SOFn (C0-CF minus DHT C4, JPG C8, DAC CC).
function jpegDims(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) {
      i += 1;
      continue;
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    if (m === 0xd9 || m === 0xda) return null;
    const len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

function gifDims(b) {
  const sig = b.toString("latin1", 0, 6);
  if (b.length < 10 || (sig !== "GIF87a" && sig !== "GIF89a")) return null;
  return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
}

function webpDims(b) {
  if (
    b.length < 30 ||
    b.toString("latin1", 0, 4) !== "RIFF" ||
    b.toString("latin1", 8, 12) !== "WEBP"
  )
    return null;
  const chunk = b.toString("latin1", 12, 16);
  if (chunk === "VP8X") return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
  if (chunk === "VP8L" && b[20] === 0x2f) {
    const bits = b.readUInt32LE(21);
    return { w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8 " && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
    return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

const DIMS = { png: pngDims, jpg: jpegDims, jpeg: jpegDims, gif: gifDims, webp: webpDims };

const KTX2_ID = Buffer.from([
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
]);
function ktx2Dims(b) {
  if (b.length < 28 || !b.subarray(0, 12).equals(KTX2_ID)) return null;
  return { w: b.readUInt32LE(20), h: Math.max(1, b.readUInt32LE(24)) };
}

/** Dimensions from an image header prefix of any known format (PNG, JPEG, WebP, GIF, KTX2), or null. */
export function headerDims(b) {
  for (const f of [pngDims, jpegDims, webpDims, gifDims, ktx2Dims])
    try {
      const d = f(b);
      if (d) return d;
    } catch {}
  return null;
}

export const preempted = () => Object.assign(new Error("scan preempted"), { code: "PREEMPTED" });
const CHUNK = 1024 * 1024;

/** Hash in 1 MB chunks, asking `preempt()` before each: a user request halts it mid-file (throws
 *  PREEMPTED; nothing is kept). Only images keep their bytes (for DIMS), so a clip costs no memory. */
function readPreemptible(absPath, fsLike, preempt, keep) {
  const h = createHash("sha256");
  const parts = [];
  let bytes = 0;
  const fd = fsLike.openSync(absPath, "r");
  try {
    const buf = Buffer.alloc(CHUNK);
    for (;;) {
      if (preempt()) throw preempted();
      const n = fsLike.readSync(fd, buf, 0, CHUNK, null);
      if (n <= 0) break;
      const part = buf.subarray(0, n);
      h.update(part);
      if (keep) parts.push(Buffer.from(part));
      bytes += n;
    }
  } finally {
    fsLike.closeSync(fd);
  }
  return { bytes, sha256: h.digest("hex"), buf: keep ? Buffer.concat(parts) : null };
}

export function probeMedia(absPath, { fsLike = { readFileSync }, preempt = null } = {}) {
  const ext = extOf(absPath);
  const meta = MEDIA_EXT[ext] ?? { kind: null, mediaType: null };
  if (preempt?.()) throw preempted();
  const chunked =
    preempt && typeof fsLike.openSync === "function" && typeof fsLike.readSync === "function";
  const r = chunked ? readPreemptible(absPath, fsLike, preempt, Boolean(DIMS[ext])) : null;
  const buf = r ? r.buf : fsLike.readFileSync(absPath);
  const dims = buf ? (DIMS[ext]?.(buf) ?? null) : null;
  return {
    bytes: r ? r.bytes : buf.length,
    sha256: r ? r.sha256 : createHash("sha256").update(buf).digest("hex"),
    mediaType: meta.mediaType,
    kind: meta.kind,
    w: dims ? dims.w : null,
    h: dims ? dims.h : null,
  };
}

export function toRepoRel(repoRoot, absOrRel) {
  const raw = String(absOrRel).replace(/\\/g, "/");
  const abs = isAbsolute(raw) ? resolve(raw) : resolve(repoRoot, raw);
  const rel = relative(resolve(repoRoot), abs).replace(/\\/g, "/");
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    const err = new Error(`path is outside the repo: ${absOrRel}`);
    err.code = "OUTSIDE_REPO";
    throw err;
  }
  return rel;
}

// Which folders are excluded (mandatory + the editable Ignored folders) is art-scan-policy.mjs.
// Under a Godot project (`res://`), `android/build/` is the installed Gradle template that export
// regenerates, and `android/build-<version>/` an old one that was kept: never art, and thousands of
// directories the scan would otherwise walk.
const GODOT_BUILD_OUTPUT = /^android\/build(?:-(?:\d+\.\d+[^/]*|old(?:-\d+)?))?\//;
// The harness tree is an ALLOW-list: under `.playdreams/` only the studio store holds project art.
// Everything else there (runtime output, caches, figma-review, tmp, companion, the registry) never is.
const HARNESS_PREFIX = ".playdreams/";
export const STUDIO_PREFIX = ".playdreams/var/jen/sprite-studio/";
// Dani's trees: the default of `artStudio.marketingDirs` (art-categories.mjs `marketingDirs`).
export const DEFAULT_MARKETING_DIRS = [
  "art/marketing",
  "fastlane",
  "store-bundle",
  "docs/marketing",
];
const MARKETING_PREFIXES = DEFAULT_MARKETING_DIRS.map((d) => `${d}/`);

const under = (rel, dir) => dir !== "." && dir !== "" && rel.startsWith(`${dir}/`);

function isBuild(rel, gameDir, mode, engine) {
  if (hasServedDirs(engine)) return servedDirOf(rel, gameDir, mode, engine) !== null; // web, Unity
  if (mode === "subdir") return under(rel, gameDir);
  if (mode === "prototypes-workspace") return /^prototypes\/[^/]+\/./.test(rel);
  if (mode === "repo-root") return !rel.startsWith(".playdreams/") && !rel.startsWith("docs/");
  return under(rel, gameDir); // unset: build only when gameDir is a real subdir
}

// In the harness developer's own repo the only real art is the docs diagrams and the studio store;
// the rest of the tree is harness source, templates, fixtures and spikes.
const DEV_REPO_ART = ["docs/"];

export function classifyLocation(
  rel,
  {
    gameDir = ".",
    gameDirMode: mode = "unset",
    devRepo = false,
    godotRoot = null,
    excludeDirs = [],
    ignore = DEFAULT_POLICY,
    git = null,
    gitAllow = [],
    engine = null,
  } = {},
) {
  const r = String(rel).replace(/\\/g, "/").replace(/^\.\//, "");
  const dir = String(gameDir).replace(/\\/g, "/").replace(/\/+$/, "") || ".";
  // Screenshots are never hidden: listed under their own Gallery chip, whatever git or the Ignored
  // folders list say about the screenshot folder itself (owner request 2026-12-16).
  const shot = screenshotTree(r, { ignore, devRepo, excludeDirs });
  if (shot !== null) return shot ? "screenshot" : "excluded";
  if (excludedByPolicy(r, ignore)) return "excluded"; // mandatory + Ignored folders, one policy
  if (excludeDirs.some((d) => r === d || r.startsWith(`${d}/`))) return "excluded";
  if (godotRoot != null) {
    const res = godotRoot === "." ? "" : `${godotRoot}/`;
    if (r.startsWith(res) && GODOT_BUILD_OUTPUT.test(r.slice(res.length))) return "excluded";
  }
  if (r.startsWith(STUDIO_PREFIX)) return "studio";
  if (r.startsWith(HARNESS_PREFIX)) return "excluded";
  if (devRepo && !DEV_REPO_ART.some((p) => r.startsWith(p))) return "excluded";
  if (MARKETING_PREFIXES.some((p) => r.startsWith(p))) return "marketing";
  // Gitignored = never art (agent captures, build output), unless `artStudio.gitignoredArt` keeps it.
  if (git && git.statusOf(r) === "ignored" && !gitAllow.some((d) => r === d || under(r, d)))
    return "excluded";
  if (isBuild(r, dir, mode, engine)) return "build";
  return "wip";
}

// `artStudio.excludeDirs`: repo-relative directories the project keeps out of every art list (e.g.
// copies of old worktrees). Entries that are not strings or leave the repo are dropped.
function excludeDirsOf(cfg) {
  const list = cfg?.artStudio?.excludeDirs;
  if (!Array.isArray(list)) return [];
  return list
    .filter((d) => typeof d === "string")
    .map((d) => d.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, ""))
    .filter((d) => d && d !== "." && !d.startsWith("/") && !/^[a-zA-Z]:/.test(d))
    .filter((d) => !d.split("/").includes(".."));
}

export function locationContext(repoRoot, { git: gitOpts } = {}) {
  const cfg = gdc.readConfig(repoRoot);
  const respectGitignore = cfg?.artStudio?.respectGitignore !== false;
  const gameDir = gdc.gameDirRel(cfg);
  const excludeDirs = excludeDirsOf(cfg);
  return {
    gameDir,
    gameDirMode: gdc.gameDirMode(cfg),
    engine: gdc.projectEngine(cfg, gdc.readScopeState(repoRoot)), // web/Unity: served dirs
    devRepo: inHarnessDevRepo(repoRoot),
    // The game dir when it holds a Godot project: its `res://` root for the build-output rule.
    godotRoot: existsSync(join(repoRoot, gameDir, "project.godot")) ? gameDir : null,
    // Present only when configured, so a project without it keeps its context shape.
    ...(excludeDirs.length ? { excludeDirs } : {}),
    ignore: exclusionPolicy(cfg), // re-read per call: a settings change applies without a restart
    // Git facts (art-git-paths.mjs, one memoised status per home): gitignored paths are excluded.
    respectGitignore,
    git: respectGitignore ? gitPaths(repoRoot, gitOpts) : GIT_UNKNOWN,
    gitAllow: gitAllowOf(cfg),
  };
}
