// The artifact half every video adapter shares: stream a finished clip to a caller-chosen path
// (never a Buffer), hashing and counting bytes in flight, then probe the file on disk for duration
// and dimensions. Split out so Omni and Wan cannot drift on how a paid clip lands.
import { createHash } from "node:crypto";
import { createWriteStream, renameSync, rmSync } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseProbeJson, probeArgs } from "../footage-sweep.mjs";
import { execFileSync } from "../lib/env-child.mjs";

export const MAX_CLIP_BYTES = 256 * 1024 * 1024; // far above any offered clip

function tooLarge(max) {
  const e = new Error(`the clip's download is larger than ${Math.round(max / 1024 / 1024)} MB`);
  return Object.assign(e, { code: "CLIP_TOO_LARGE", gone: "the clip is too large to download" });
}

/**
 * Stream a fetch Response body to destPath. Returns { bytes, sha256 }. destPath appears only when
 * the whole body has arrived, and a body past `max` bytes is refused.
 */
export async function streamToFile(res, destPath, max = MAX_CLIP_BYTES) {
  const hash = createHash("sha256");
  let bytes = 0;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      bytes += chunk.length;
      if (bytes > max) cb(tooLarge(max));
      else cb(null, chunk);
    },
  });
  const part = `${destPath}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(part));
    renameSync(part, destPath);
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
  return { bytes, sha256: hash.digest("hex") };
}

// The production probe: ffprobe via the same pure argv builder and parser the extraction path uses.
// Tests inject ctx.probe and never reach this.
function defaultProbe(path, ctx) {
  const bin = ctx.ffprobeBin ?? "ffprobe";
  const p = parseProbeJson(
    execFileSync(bin, probeArgs(path), { encoding: "utf8", windowsHide: true }),
  );
  return { durationSec: p.durationS, width: p.width, height: p.height };
}

/** `clip` with the saved file's length and size. A failure is this machine's, not the job's. */
export function probeClip(path, ctx = {}, clip = {}) {
  try {
    const d = (ctx.probe ?? defaultProbe)(path, ctx) ?? {};
    const { durationSec = null, width = null, height = null } = d;
    return { ...clip, durationSec, width, height };
  } catch (e) {
    const none = "ffprobe is not installed (it comes with ffmpeg)";
    const why = e.code === "ENOENT" ? none : "ffprobe could not open it";
    const err = new Error(`The video is saved, but ${why}`, { cause: e });
    throw Object.assign(err, { code: "LOCAL_PROBE", local: true, clip });
  }
}
