// The picker's pre-filled load form: the detected grid (or clip timing) of one catalog item, and
// the recorded-source label every sheet card carries. Glue over sprite-studio-grid-detect.mjs; a
// card never decodes pixels (no guess), the load form does. Clips are probed by ffprobe, injectable.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { deriveFfprobeBin, parseProbeJson, probeArgs } from "./footage-sweep.mjs";
import { ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { detectSheetGrid } from "./sprite-studio-grid-detect.mjs";
import { resolvePick, sheetMetaPath } from "./sprite-studio-open.mjs";
import { rectsFromMeta } from "./sprite-studio-open-sheet.mjs";

/** ffprobe over a contained clip, or null when ffmpeg is not installed. */
export function ffprobe(abs) {
  const pre = ffmpegPreflight();
  if (!pre.ok) return null;
  const out = execFileSync(deriveFfprobeBin(pre.bin), probeArgs(abs), {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    timeout: 15000,
  });
  return parseProbeJson(out);
}

// Probed clips, keyed by path + size + mtime: an edited clip is probed again.
const clipCache = new Map();

/** A clip's fps and frame count from its container (ffprobe through `probe`), or null. */
export function detectClip(abs, { probe } = {}) {
  let st;
  try {
    st = statSync(abs);
  } catch {
    return null;
  }
  const key = `${abs}:${st.size}:${st.mtimeMs}`;
  if (clipCache.has(key)) return clipCache.get(key);
  let out = null;
  try {
    const p = probe?.(abs);
    const fps = p?.avgFrameRate ?? p?.rFrameRate ?? null;
    const frames = p?.nbFrames ?? (fps && p?.durationS ? Math.round(fps * p.durationS) : null);
    if (fps)
      out = {
        fps: Math.round(fps * 1000) / 1000,
        frames,
        durationSec: p.durationS ?? null,
        label: `${frames ?? "?"} frames · ${Math.round(fps * 100) / 100} fps · from the container`,
      };
  } catch {
    out = null;
  }
  clipCache.set(key, out);
  return out;
}

function recordedRects(abs, size) {
  const p = sheetMetaPath(abs);
  if (!p) return null;
  try {
    return rectsFromMeta(JSON.parse(readFileSync(p, "utf8")), size);
  } catch {
    return null;
  }
}

/** Catalog items with a `grid` label: recorded sources for sheets, file names for frame sets. */
export function withGrids(ctx, items) {
  return items.map((it) => {
    if (it.kind === "sequence")
      return {
        ...it,
        grid: { frames: it.frameCount, label: `${it.frameCount} frames · from file names` },
      };
    if (it.kind !== "sheet" || !it.path || !(it.w > 0 && it.h > 0)) return it;
    try {
      const size = { width: it.w, height: it.h };
      const abs = join(ctx.repoRoot, it.path);
      if (!existsSync(abs)) return it;
      const g = detectSheetGrid(ctx.repoRoot, it.path, {
        size,
        guess: false,
        sheetMeta: recordedRects(abs, size),
      });
      return g
        ? {
            ...it,
            grid: {
              columns: g.columns,
              rows: g.rows,
              frames: g.frames,
              label: g.label,
              others: g.others,
            },
          }
        : it;
    } catch {
      return it;
    }
  });
}

/**
 * The load form's values for one item: { kind, columns?, rows?, frames?, fps?, label, others,
 * guessed, manual } (manual = nothing found; the owner types the grid).
 */
export function detectFor(ctx, id, { probe = ffprobe } = {}) {
  const sel = { id };
  if (/^seq:/.test(id) || !/^i-/.test(id)) {
    const pick = resolvePick(ctx, sel, "motion");
    if (pick.kind === "clip") {
      const c = detectClip(pick.abs, { probe });
      return c
        ? {
            kind: "clip",
            fps: c.fps,
            frames: c.frames,
            label: c.label,
            others: [],
            guessed: false,
            manual: false,
          }
        : {
            kind: "clip",
            label: "the clip's own timing (ffprobe is not available)",
            others: [],
            guessed: false,
            manual: false,
          };
    }
    if (pick.kind === "sequence")
      return {
        kind: "sequence",
        frames: pick.frames.length,
        fps: 12,
        label: `${pick.frames.length} frames · from file names`,
        others: [],
        guessed: false,
        manual: false,
      };
    const g = detectSheetGrid(ctx.repoRoot, pick.rel, {
      sheetMeta: recordedRects(pick.abs, sizeOf(pick.abs)),
    });
    if (!g)
      return {
        kind: "sheet",
        fps: 12,
        label: "no grid recorded: enter columns and rows",
        others: [],
        guessed: false,
        manual: true,
      };
    return {
      kind: "sheet",
      columns: g.columns,
      rows: g.rows,
      frames: g.frames,
      fps: g.fps ?? 12,
      label: g.label,
      others: g.others,
      guessed: g.guessed,
      manual: false,
    };
  }
  return { kind: "image", label: "", others: [], guessed: false, manual: false };
}

function sizeOf(abs) {
  const b = readFileSync(abs);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
