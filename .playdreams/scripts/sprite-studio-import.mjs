#!/usr/bin/env node
// Import a clip into Sprite Studio. It DRIVES the console pipeline — ffmpeg extraction, the clean
// pass and the contiguous writer are the existing functions — and adds only the store around them:
// a take, its raw/ and clean/ frames kept forever, and a clean artifact. The page reaches it through
// the upload queue with a server-chosen staging file; this CLI serves automation and fixtures.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveWriteTarget } from "./art-write-root.mjs";
import { deriveFfprobeBin, parseProbeJson, probeArgs, sha256File } from "./footage-sweep.mjs";
import { extractFrames, ffmpegPreflight, listFrames } from "./jen-frames-ffmpeg.mjs";
import { DEFAULT_KEY } from "./jen-frames-matte.mjs";
import { DEFAULT_MAXDIM, decodeOne } from "./jen-video-to-frames.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { decodePng } from "./png-codec.mjs";
import { addAction } from "./sprite-studio-actions.mjs";
import { assertLive, checkoutOf } from "./sprite-studio-checkout-state.mjs";
import { cleanWindowed } from "./sprite-studio-clean-windowed.mjs";
import { parseLineage } from "./sprite-studio-clip-limits.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { frameLeaf, paths, storeRoot } from "./sprite-studio-paths.mjs";
import { PROGRESS_PREFIX } from "./sprite-studio-progress.mjs";
import { hashRecipe } from "./sprite-studio-recipes.mjs";
import { createCharacter, initStore, readCharacter } from "./sprite-studio-store-core.mjs";
import {
  allocateTake,
  importCleanRecipe,
  recordClean,
  writeTakeRecord,
} from "./sprite-studio-takes.mjs";

export const MAX_FRAME_DIM = 4096;

function ensureAction(root, characterId, actionId, now) {
  try {
    readCharacter(root, characterId);
  } catch (e) {
    if (e.code !== "NOT_FOUND") throw e;
    createCharacter(
      root,
      { id: characterId, displayName: characterId, kind: "character" },
      { now },
    );
  }
  if (!readCharacter(root, characterId).actions.some((a) => a.id === actionId))
    addAction(root, characterId, { actionId, label: actionId, kind: "loop", now });
}

function shaOfFiles(files) {
  const h = createHash("sha256");
  for (const f of files) h.update(sha256File(f));
  return h.digest("hex");
}

function decodeChecked(file) {
  let png;
  try {
    png = decodePng(readFileSync(file));
  } catch {
    throw new StoreError("BAD_IMAGE", `${basename(file)} is not a decodable PNG`);
  }
  if (png.width > MAX_FRAME_DIM || png.height > MAX_FRAME_DIM)
    throw new StoreError("BAD_IMAGE", `${basename(file)} is larger than ${MAX_FRAME_DIM}px`);
  return png;
}

// Validation that can refuse runs BEFORE a take is allocated, so a refused import leaves nothing.
function precheckFrames(frames) {
  const sources = listFrames(resolve(frames));
  if (sources.length === 0)
    throw new StoreError("BAD_FIELD", "the frames folder holds no PNG files");
  for (const f of sources) decodeChecked(f);
  return { sources };
}

function importFrameFolder(p, ids, { sources }, options) {
  for (const set of ["raw", "clean"]) {
    const dir = p.frameSetDir(...ids, set);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < sources.length; i++) copyFileSync(sources[i], join(dir, frameLeaf(i + 1)));
  }
  return {
    source: "imported-frames",
    sourceSha: shaOfFiles(sources),
    rawCount: sources.length,
    cleanCount: sources.length,
    sourceFps: options.fps ?? null,
    clip: null,
    cleaner: null,
  };
}

export const CLIP_EXTS = [".mp4", ".webm", ".mov", ".mkv"];

function execText(bin, args) {
  return execFileSync(bin, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

export function probeVideo(video, { preflight, run = execText } = {}) {
  return parseProbeJson(run(deriveFfprobeBin(preflight.bin), probeArgs(video)));
}

const VIDEO_DEPS = { preflight: ffmpegPreflight, probe: probeVideo, extract: extractFrames };

function precheckVideo(video, deps) {
  const d = { ...VIDEO_DEPS, ...deps };
  const clip = resolve(video);
  const ext = extname(clip).toLowerCase();
  if (!CLIP_EXTS.includes(ext))
    throw new StoreError("BAD_FIELD", `a clip must be one of ${CLIP_EXTS.join(" ")}`);
  if (!existsSync(clip)) throw new StoreError("NOT_FOUND", `no clip at ${clip}`);
  const preflight = d.preflight();
  if (!preflight.ok) throw new StoreError("NO_FFMPEG", `${preflight.reason}. ${preflight.hint}`);
  return { clip, ext, preflight, d };
}

function importVideoClip(
  p,
  ids,
  { clip, ext, preflight, d },
  options,
  { onProgress = () => {} } = {},
) {
  const stored = join(p.takeDir(...ids), `clip${ext}`);
  copyFileSync(clip, stored); // kept forever: nothing is discarded
  const probe = d.probe(stored, { preflight });
  const fps = options.fps ?? probe.avgFrameRate;
  if (!(fps > 0)) throw new StoreError("BAD_FIELD", "ffprobe reported no frame rate — pass --fps");
  const rawPaths = d.extract({
    video: stored,
    fps,
    outDir: p.frameSetDir(...ids, "raw"),
    preflight,
  });
  if (rawPaths.length === 0) throw new StoreError("BAD_FIELD", "ffmpeg extracted no frames");
  const cleaner = {
    keepAll: Boolean(options.keepAll),
    maxdim: options.maxdim ?? DEFAULT_MAXDIM,
    autocrop: options.autocrop !== false,
    key: { ...DEFAULT_KEY, ...options.key },
  };
  // ffmpeg has already written every raw frame to disk; the clip is cleaned in
  // bounded-memory windows, not decoded whole. raw is complete now (clean 0);
  // each window advances clean toward the raw count.
  const raw = rawPaths.length;
  onProgress({ raw, clean: 0, total: raw });
  const { cleanCount } = cleanWindowed(rawPaths, {
    decode: decodeOne,
    outDir: p.frameSetDir(...ids, "clean"),
    options: cleaner,
    onProgress: ({ clean }) => onProgress({ raw, clean, total: raw }),
  });
  const sha = sha256File(stored);
  return {
    source: "imported-video",
    sourceSha: sha,
    rawCount: raw,
    cleanCount,
    sourceFps: fps,
    clip: {
      file: `clip${ext}`,
      sha256: sha,
      bytes: statSync(stored).size,
      width: probe.width,
      height: probe.height,
      durationSec: probe.durationS,
    },
    cleaner: { ...cleaner, extractFps: fps },
  };
}

const SOURCES = {
  frames: { precheck: (args) => precheckFrames(args.frames), run: importFrameFolder },
  video: { precheck: (args, deps) => precheckVideo(args.video, deps), run: importVideoClip },
};

export function importClip(
  root,
  {
    characterId,
    actionId,
    options = {},
    now = () => new Date().toISOString(),
    deps = {},
    onProgress = () => {},
    lineage = null,
    target, // the importing call's checkout: the auto-select lands there, never in main (§9.6)
    ...input
  } = {},
) {
  const kinds = Object.keys(SOURCES).filter((k) => input[k]);
  if (kinds.length !== 1)
    throw new StoreError(
      "USAGE",
      `pass exactly one of ${Object.keys(SOURCES)
        .map((k) => `--${k}`)
        .join(" / ")}`,
    );
  const source = SOURCES[kinds[0]];
  if (checkoutOf(root, target)) assertLive(target); // a vanished checkout imports nothing
  const checked = source.precheck(input, deps);
  ensureAction(root, characterId, actionId, now);
  const { takeId } = allocateTake(root, characterId, actionId, { now });
  const p = paths(root);
  const ids = [characterId, actionId, takeId];
  const got = source.run(p, ids, checked, options, { onProgress });
  const recipe = importCleanRecipe(got);
  const recipeHash = hashRecipe(recipe);
  writeTakeRecord(root, ...ids, {
    takeId,
    characterId,
    actionId,
    source: got.source,
    clip: got.clip,
    sourceFps: got.sourceFps,
    rawCount: got.rawCount,
    cleanCount: got.cleanCount,
    cleanRecipe: recipe,
    cleanRecipeHash: recipeHash,
    // Opened from the gallery: where the clip came from, pinned by the bytes that were imported.
    ...(lineage ? { lineage: { ...lineage, sha256: got.sourceSha } } : {}),
    createdAt: now(),
  });
  recordClean(root, ...ids, { recipeHash, frameCount: got.cleanCount, now, target });
  return {
    characterId,
    actionId,
    takeId,
    rawCount: got.rawCount,
    cleanCount: got.cleanCount,
    sourceFps: got.sourceFps,
  };
}

export function parseImportArgs(argv) {
  const out = { options: {} };
  const positive = (v, flag) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0)
      throw new StoreError("USAGE", `${flag} needs a positive number`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--character") out.characterId = argv[++i];
    else if (a === "--action") out.actionId = argv[++i];
    else if (a === "--frames") out.frames = argv[++i];
    else if (a === "--video") out.video = argv[++i];
    else if (a === "--repo") out.repo = argv[++i];
    else if (a === "--target") out.target = argv[++i];
    else if (a === "--lineage") out.lineage = parseLineage(argv[++i]);
    else if (a === "--fps") out.options.fps = positive(argv[++i], a);
    else if (a === "--maxdim") out.options.maxdim = positive(argv[++i], a);
    else if (a === "--keep-all") out.options.keepAll = true;
    else if (a === "--no-autocrop") out.options.autocrop = false;
    else if (a === "--rmin" || a === "--bmin" || a === "--gdiff") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n < 0) throw new StoreError("USAGE", `${a} needs a number >= 0`);
      out.options.key = { ...out.options.key, [a.slice(2)]: n };
    } else throw new StoreError("USAGE", `unknown flag: ${a}`);
  }
  if (!out.characterId || !out.actionId)
    throw new StoreError("USAGE", "--character and --action are required");
  return out;
}

const USAGE =
  "usage: node .playdreams/scripts/sprite-studio-import.mjs --character <id> --action <id> (--frames <dir> | --video <clip>) [--lineage <json>] [--fps N] [--maxdim N] [--keep-all] [--no-autocrop] [--rmin N] [--bmin N] [--gdiff N] [--repo <harness project root>]";

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    const { repo, target: editTarget, ...args } = parseImportArgs(process.argv.slice(2));
    const repoDir = repo ? resolve(repo) : repoRootFrom(import.meta.url);
    // --target <checkoutId>: the importing tab's checkout, re-resolved here (a vanished one is
    // WORKDIR_UNKNOWN before anything is imported).
    const target = editTarget ? resolveWriteTarget(repoDir, { editTarget }) : undefined;
    const root = storeRoot(repoDir);
    initStore(root, { cwd: repoDir }); // the git-ignore check runs in the repo we are importing into
    // Progress goes to STDERR so stdout stays pure result JSON; the queue diverts
    // these lines into the upload status.
    const onProgress = (counts) =>
      process.stderr.write(`${PROGRESS_PREFIX}${JSON.stringify(counts)}\n`);
    console.log(
      JSON.stringify({ ok: true, ...importClip(root, { ...args, onProgress, target }) }, null, 2),
    );
  } catch (e) {
    console.error(`[X] sprite-studio-import: ${e.message}\n${USAGE}`);
    process.exit(1);
  }
}
