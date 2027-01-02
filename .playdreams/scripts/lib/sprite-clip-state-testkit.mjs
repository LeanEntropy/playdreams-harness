// Fixtures for the clip-state suites (plan 2026-11-20 S7, S8): a sprite workspace with two
// registered clips, a store character "sparrow", and the import queue replaced by the SAME importer
// run in-process with ffmpeg injected (one distinct frame per 1/fps second of a `durationS` clip).
// A plain module, NOT a *.test.mjs.
import { join } from "node:path";
import { listFrames } from "../jen-frames-ffmpeg.mjs";
import { writeFrameFolder } from "../sprite-studio-fixture.mjs";
import { writeJsonAtomic } from "../sprite-studio-fs.mjs";
import { importClip } from "../sprite-studio-import.mjs";
import { paths } from "../sprite-studio-paths.mjs";
import { createCharacter } from "../sprite-studio-store-core.mjs";

/** Injected ffmpeg: a clip of `durationS` seconds probes at `native` fps and extracts at `fps`. */
export const videoDeps = ({ durationS = 1.25, native = 30 } = {}) => ({
  preflight: () => ({ ok: true, bin: "ffmpeg" }),
  probe: () => ({ avgFrameRate: native, width: 32, height: 32, durationS }),
  extract: ({ fps, outDir }) =>
    listFrames(
      writeFrameFolder(outDir, Math.max(1, Math.round(durationS * fps)), {
        ground: [255, 0, 255, 255],
      }),
    ),
});

/** The queue's job run at once: the status file says done (or failed) exactly as the queue writes it. */
export function syncEnqueue(deps, { L, calls = [] } = {}) {
  let n = 0;
  return (ctx, job) => {
    n++;
    const uploadId = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    calls.push(job);
    const file = join(paths(ctx.root).tmp, "uploads", `${uploadId}.json`);
    const base = { characterId: job.characterId, actionId: job.actionId };
    const target = job.target ? { checkoutId: job.target, root: L.a } : undefined;
    try {
      const r = importClip(ctx.root, {
        ...base,
        video: job.sourcePath,
        lineage: job.lineage,
        options: job.fps ? { fps: job.fps } : {},
        now: ctx.now,
        deps,
        target,
      });
      writeJsonAtomic(file, { ...base, state: "done", takeId: r.takeId }, paths(ctx.root).tmp);
    } catch (e) {
      writeJsonAtomic(file, { ...base, state: "failed", error: e.message }, paths(ctx.root).tmp);
    }
    return { uploadId };
  };
}

/** `w` (sprite-workspace-testkit) with clips fly / hop registered and the queue run in-process. */
export async function clipWorkspace(w, { character = true, durationS, native } = {}) {
  const clips = {
    fly: w.put("art/ui/wip/fly/clip.mp4", Buffer.from("fly-clip")),
    hop: w.put("art/ui/wip/hop/clip.mp4", Buffer.from("hop-clip")),
  };
  if (character)
    createCharacter(
      w.ctx.root,
      { id: "sparrow", displayName: "Sparrow", kind: "character" },
      { now: w.ctx.now },
    );
  const calls = [];
  w.ctx.deps = {
    ...(w.ctx.deps ?? {}),
    enqueueImport: syncEnqueue(videoDeps({ durationS, native }), { L: w.L, calls }),
    // The clip's facts as ffprobe would give them (art-video-meta.mjs), so no real probe runs.
    probeVideo: () => {
      const d = durationS ?? 1.25;
      const f = native ?? 30;
      return {
        container: "mp4",
        codec: "h264",
        width: 32,
        height: 32,
        durationSec: d,
        fps: f,
        frameCount: Math.round(d * f),
        audio: false,
      };
    },
  };
  return { ...w, clips, calls };
}
