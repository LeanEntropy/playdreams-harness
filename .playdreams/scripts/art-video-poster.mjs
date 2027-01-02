// Video posters for the Gallery (plan 2026-11-20 §5).
//
//   posterTime(durationSec) -> seconds: min(1.0, duration x 0.1); 0 when the duration is unknown.
//   posterKey(sha256, size) -> previewKey(sha256, ["poster:v1"], size): never an image preview key.
//   posterFor(home, { root, rel, sha256, size }, { ffmpeg, probe, fsLike, now, capBytes })
//     -> { path, mime: "image/png" } | { none: "ffmpeg-missing", hint } | { none: "decode-failed" }
//     A cached poster is served (and touched) without reading the clip. On a miss the clip at
//     root/rel must still hash to sha256 (else throws code CHANGED), then ffmpeg extracts one frame
//     at posterTime(videoMeta duration), longest side scaled down to `size`, as PNG. The entry goes
//     through the preview cache's own writer, so posters share its directory, cap and LRU.
//   posterForAsync(home, at, opts) -> the same answers without blocking the host: async hash (stream,
//     memoised by art-file-sha.mjs), async ffmpeg child, metadata from the MP4 boxes (no ffprobe
//     spawn) unless a probe seam is given. The Gallery's preview route uses it.
//   ffmpegBinAsync() -> Promise<bin | null>: the ffmpeg lookup as async children, once per process.
//   ffmpeg(args): runs ffmpeg with an argv array (output path last); null = not installed. The
//     default resolves ffmpegPreflight once and runs through lib/env-child.mjs (timeout,
//     windowsHide, never a shell).
import { createHash, randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { fileSha, fileShaAsync } from "./art-file-sha.mjs";
import {
  MAX_PREVIEW_SIZE,
  previewDir,
  previewKey,
  touchEntry,
  writePreviewEntry,
} from "./art-preview-cache.mjs";
import { videoMeta } from "./art-video-meta.mjs";
import { candidatePaths, ffmpegPreflight, installHint } from "./jen-frames-ffmpeg.mjs";
import { execFile, execFileSync } from "./lib/env-child.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

export const POSTER_DEP = "poster:v1";
const HEX64 = /^[0-9a-f]{64}$/;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FFMPEG_TIMEOUT_MS = 60_000;
const CHUNK = 1024 * 1024;
const execFileP = promisify(execFile);

export function posterTime(durationSec) {
  const d = typeof durationSec === "number" ? durationSec : Number.NaN;
  if (!Number.isFinite(d) || d <= 0) return 0;
  return Math.round(Math.min(1, d * 0.1) * 1000) / 1000;
}

export const posterKey = (sha256, size) => previewKey(sha256, [POSTER_DEP], size);

let resolved; // { run, hint } once ffmpegPreflight has answered
function defaultFfmpeg() {
  if (resolved === undefined) {
    const pre = ffmpegPreflight();
    resolved = pre.ok
      ? {
          run: (args) =>
            execFileSync(pre.bin, args, {
              stdio: ["ignore", "ignore", "ignore"],
              windowsHide: true,
              timeout: FFMPEG_TIMEOUT_MS,
            }),
        }
      : { run: null, hint: pre.hint };
  }
  return resolved;
}

function changed(rel) {
  return Object.assign(new Error(`poster: ${rel} changed on disk`), { code: "CHANGED" });
}

/** sha256 of a file read in chunks: clips can be hundreds of MB. */
function hashFile(abs, fs) {
  const h = createHash("sha256");
  const fd = fs.openSync(abs, "r");
  try {
    const buf = Buffer.alloc(CHUNK);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, null);
      if (n <= 0) break;
      h.update(n === CHUNK ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

export function posterArgs({ abs, at, size, out }) {
  const scale = `scale='min(${size},iw)':'min(${size},ih)':force_original_aspect_ratio=decrease`;
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    String(at),
    "-i",
    abs,
    "-frames:v",
    "1",
    "-vf",
    scale,
    "-f",
    "image2",
    "-c:v",
    "png",
    "-update",
    "1",
    out,
  ];
}

/** Validate a request; a cached poster is { done }, else the job the extraction needs. */
function posterJob(home, { root, rel, sha256: want, size }, opts) {
  const { fsLike = nodeFs, now = Date.now } = opts;
  if (!Number.isInteger(size) || size < 1 || size > MAX_PREVIEW_SIZE)
    throw new Error(`poster: size must be an integer 1..${MAX_PREVIEW_SIZE}`);
  if (typeof want !== "string" || !HEX64.test(want))
    throw new Error("poster: sha256 must be 64 lower-case hex");
  const abs = resolve(root, rel);
  if (escapesDir(relative(resolve(root), abs))) throw new Error(`poster: ${rel} is outside root`);
  const name = `${posterKey(want, size)}.png`;
  const path = join(previewDir(home), name);
  if (fsLike.existsSync(path)) {
    touchEntry(path, now, fsLike);
    return { done: { path, mime: "image/png" } };
  }
  return { abs, rel, want, size, name };
}

/** The ffmpeg argv and its temp output for a verified job. */
function extraction(home, job, opts, probe) {
  const { fsLike = nodeFs } = opts;
  const meta = videoMeta(home, job.abs, job.want, {
    fsLike,
    ...(probe !== undefined ? { probe } : {}),
  });
  const dir = previewDir(home);
  fsLike.mkdirSync(dir, { recursive: true });
  const out = join(dir, `.${job.name}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`);
  return {
    args: posterArgs({ abs: job.abs, at: posterTime(meta?.durationSec), size: job.size, out }),
    out,
  };
}

function readOut(out, fsLike) {
  try {
    return fsLike.readFileSync(out);
  } catch {
    return null;
  } finally {
    try {
      fsLike.rmSync(out, { force: true });
    } catch {}
  }
}

function finish(home, job, png, opts) {
  const { fsLike = nodeFs, now = Date.now, capBytes } = opts;
  if (!png || png.length < PNG_SIG.length || !png.subarray(0, 8).equals(PNG_SIG))
    return { none: "decode-failed" };
  return writePreviewEntry(home, job.name, png, { fsLike, now, capBytes });
}

const noFfmpeg = (ff) => ({ none: "ffmpeg-missing", ...(ff.hint ? { hint: ff.hint } : {}) });

export function posterFor(home, at, opts = {}) {
  const job = posterJob(home, at, opts);
  if (job.done) return job.done;
  const { fsLike = nodeFs } = opts;
  const sha = fsLike === nodeFs ? fileSha(job.abs) : hashFile(job.abs, fsLike); // memoised
  if (sha !== job.want) throw changed(job.rel);
  const ff = opts.ffmpeg === undefined ? defaultFfmpeg() : { run: opts.ffmpeg };
  if (!ff.run) return noFfmpeg(ff);
  const { args, out } = extraction(home, job, opts, opts.probe);
  try {
    ff.run(args);
  } catch {}
  return finish(home, job, readOut(out, fsLike), opts);
}

let binAsync; // Promise<bin | null>, resolved once per process
/** The ffmpeg binary, found without blocking: each candidate's `-version` is an async child. */
export function ffmpegBinAsync() {
  binAsync ??= (async () => {
    for (const bin of candidatePaths()) {
      if (/[/]/.test(bin) && !nodeFs.existsSync(bin)) continue;
      try {
        const opts = { encoding: "utf8", windowsHide: true, timeout: 10_000 };
        const { stdout } = await execFileP(bin, ["-version"], opts);
        if (/ffmpeg version/i.test(String(stdout).split(/\r?\n/)[0])) return bin;
      } catch {}
    }
    return null;
  })();
  return binAsync;
}

/**
 * posterFor without blocking the host: the clip is hashed through a read stream (memoised), ffmpeg
 * runs as an async child, and a missing metadata cache is filled from the MP4 boxes (no ffprobe
 * spawn) unless a `probe` seam is given. Same answers and errors as posterFor.
 */
export async function posterForAsync(home, at, opts = {}) {
  const job = posterJob(home, at, opts);
  if (job.done) return job.done;
  const { fsLike = nodeFs } = opts;
  const sha = fsLike === nodeFs ? await fileShaAsync(job.abs) : hashFile(job.abs, fsLike);
  if (sha !== job.want) throw changed(job.rel);
  let run = opts.ffmpeg;
  if (run === undefined) {
    const bin = await ffmpegBinAsync();
    if (!bin) return noFfmpeg({ hint: installHint() });
    const o = { windowsHide: true, timeout: FFMPEG_TIMEOUT_MS };
    run = (args) => execFileP(bin, args, o);
  }
  if (!run) return noFfmpeg({});
  const { args, out } = extraction(home, job, opts, opts.probe !== undefined ? opts.probe : null);
  try {
    await run(args);
  } catch {}
  return finish(home, job, readOut(out, fsLike), opts);
}
