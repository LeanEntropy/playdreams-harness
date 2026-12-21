// The artifact half every video adapter shares: stream a finished clip to a caller-chosen path
// (never a Buffer), hashing and counting bytes in flight, then probe the file on disk for duration
// and dimensions. Split out so Veo and Wan cannot drift on how a paid clip lands.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseProbeJson, probeArgs } from "../footage-sweep.mjs";
import { execFileSync } from "../lib/env-child.mjs";

/** Stream a fetch Response body to destPath. Returns { bytes, sha256 }. */
export async function streamToFile(res, destPath) {
  const hash = createHash("sha256");
  let bytes = 0;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(destPath));
  return { bytes, sha256: hash.digest("hex") };
}

// The production probe: ffprobe via the same pure argv builder and parser the extraction path uses.
// Tests inject ctx.probe and never reach this.
export function defaultProbe(path, ctx = {}) {
  const bin = ctx.ffprobeBin ?? "ffprobe";
  const out = execFileSync(bin, probeArgs(path), { encoding: "utf8", windowsHide: true });
  const p = parseProbeJson(out);
  return { durationSec: p.durationS, width: p.width, height: p.height };
}
