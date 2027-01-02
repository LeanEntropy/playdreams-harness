// The finished clip of one take on disk. A clip that was saved but can't be opened here (no ffprobe,
// or a damaged file) is used again instead of being downloaded at every question. What the host sent
// may itself be wrong, so a fresh copy is fetched after a day, until the same file came twice.
import { existsSync } from "node:fs";
import { sha256File } from "./footage-sweep.mjs";
import { probeClip } from "./video-providers/download.mjs";

const FRESH_COPY_MS = 24 * 60 * 60_000;

function usable(saved, clipPath, now) {
  if (!saved || !(saved.same || Math.abs(now - saved.at) < FRESH_COPY_MS)) return false;
  return existsSync(clipPath) && sha256File(clipPath) === saved.sha256;
}

/**
 * The clip's facts, from the saved file or the provider. A clip that can't be opened throws with
 * `local` and `saved`, which the caller keeps on the job as `savedClip`.
 */
export async function takeClip(rec, clipPath, { provider, ctx, now }) {
  const old = rec.savedClip;
  const reuse = usable(old, clipPath, now());
  try {
    if (!reuse) return await provider.fetchResult(rec.providerJobId, clipPath, ctx);
    const { bytes, sha256, mimeType } = old;
    return probeClip(clipPath, ctx, { bytes, sha256, mimeType });
  } catch (e) {
    if (e?.local && e.clip) {
      const facts = reuse ? old : { ...e.clip, at: now(), same: e.clip.sha256 === old?.sha256 };
      e.saved = { ...facts, problem: e.message };
    }
    throw e;
  }
}
