// footage-trace — extracts the OBSERVABLE STATE TRACE that rule inference runs on.
//
// This is the I/O half: ffmpeg, frames, disk. The measurements live in
// footage-state.mjs and the inference in footage-rules.mjs. Nothing here concludes
// anything about the game.
//
// It samples the slotted band at NATIVE resolution — item identity is the whole
// point and a quarter-width frame throws away the item face — and the rest of the
// screen downscaled, because all that is wanted from it is "did this region change".
//
// CONSTRAINTS HELD. ffmpeg is the only binary, invoked through execFileSync with an
// argument array (never a shell pipe). Frames are decoded one at a time and
// discarded; the output is compact JSON.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  capacityReadings,
  columnEdgeEnergy,
  containerExtent,
  temporalMedian,
} from "./footage-container.mjs";
import { highPassMask } from "./footage-regions.mjs";
import {
  boxFill,
  brightRows,
  cellDescriptor,
  chroma,
  contentRuns,
  indexBox,
  itemMask,
  itemThreshold,
  maskColumns,
  normToPx,
  otsu,
  packingGeometry,
} from "./footage-state.mjs";
import { ffmpegPreflight, listFrames } from "./jen-frames-ffmpeg.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { REFERENCE_DIR } from "./paths.mjs";

export const TRACE_DEFAULTS = {
  fps: 12, // state sampling rate; a match animation is ~0.3s, so 0.083s steps resolve it
  cfrFps: 24, // the source is VFR and its timestamps lie
  smallWidth: 192, // downscaled full frame, used only for "did this region change"
  bandTop: 0.095, // the band, taken FULL WIDTH so the item count is re-derivable
  bandBottom: 0.195,
  sampleFrames: 300, // frames used to learn the threshold and packing geometry
  colFrac: 0.15, // share of the item row window a column must be bright to count
  rowFrac: 0.35, // share of the peak row brightness that bounds the item row window
  insetFrac: 0.08, // slot-box inset, so a neighbour's edge cannot bleed into a fill ratio
};

export const DEFAULT_TRACE_OUT = `${REFERENCE_DIR}/state-trace.json`;

export function cfrArgs({ video, out, fps }) {
  return ["-y", "-i", video, "-vf", `fps=${fps}`, "-fps_mode", "cfr", "-an", out];
}

export function bandArgs({ video, fps, crop, outDir }) {
  return [
    "-y",
    "-i",
    video,
    "-vf",
    `fps=${fps},crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`,
    join(outDir, "b_%05d.png"),
  ];
}

export function smallArgs({ video, fps, width, outDir }) {
  return ["-y", "-i", video, "-vf", `fps=${fps},scale=${width}:-2`, join(outDir, "s_%05d.png")];
}

export function evenSample(items, n) {
  if (items.length <= n) return [...items];
  const out = [];
  for (let i = 0; i < n; i++) out.push(items[Math.round((i * (items.length - 1)) / (n - 1))]);
  return [...new Set(out)];
}

export function inSpans(tS, spans) {
  return spans.some((s) => tS >= s.startS && tS <= s.endS);
}

// The row window items occupy, from an accumulated row-brightness profile. Taken
// from the footage because an item that bounces on arrival is taller than its
// resting box, and a window cropped to the resting box loses the arrival frame.
export function rowWindow(rowAcc, frac) {
  let peak = 0;
  for (const v of rowAcc) if (v > peak) peak = v;
  const need = peak * frac;
  let y0 = 0;
  let y1 = rowAcc.length - 1;
  while (y0 < rowAcc.length && rowAcc[y0] < need) y0++;
  while (y1 > y0 && rowAcc[y1] < need) y1--;
  return { y0, y1: y1 + 1, peak };
}

function ensureFrames(bin, dir, args) {
  mkdirSync(dir, { recursive: true });
  if (!listFrames(dir).length) execFileSync(bin, args, { stdio: "ignore" });
  return listFrames(dir);
}

export async function traceState({ video, layout, workDir, out, opts = {} } = {}) {
  const cfg = { ...TRACE_DEFAULTS, ...opts };
  const pre = ffmpegPreflight();
  if (!pre.ok) return { ok: false, reason: pre.reason, hint: pre.hint };
  if (!existsSync(video)) return { ok: false, reason: `video not found: ${video}` };
  const { decodePng } = await import("./png-codec.mjs");
  mkdirSync(workDir, { recursive: true });

  const size = { width: layout.source.width, height: layout.source.height };
  const crop = normToPx({ x: 0, y: cfg.bandTop, w: 1, h: cfg.bandBottom - cfg.bandTop }, size);
  const cfr = join(workDir, "cfr.mp4");
  if (!existsSync(cfr))
    execFileSync(pre.bin, cfrArgs({ video, out: cfr, fps: cfg.cfrFps }), { stdio: "ignore" });
  const bandDir = join(workDir, "band");
  const smallDir = join(workDir, "small");
  const bandPaths = ensureFrames(
    pre.bin,
    bandDir,
    bandArgs({ video: cfr, fps: cfg.fps, crop, outDir: bandDir }),
  );
  const smallPaths = ensureFrames(
    pre.bin,
    smallDir,
    smallArgs({ video: cfr, fps: cfg.fps, width: cfg.smallWidth, outDir: smallDir }),
  );
  if (bandPaths.length < 20) return { ok: false, reason: `only ${bandPaths.length} band frames` };

  const gameplay = layout.screens.find((s) => s.role === "gameplay");
  if (!gameplay) return { ok: false, reason: "layout has no gameplay screen" };
  const spans = gameplay.occurrences;
  const atS = (i) => Number((i / cfg.fps).toFixed(3));
  const load = (p) => decodePng(readFileSync(p));
  const playIdx = bandPaths.map((_, i) => i).filter((i) => inSpans(atS(i), spans));
  const sampleIdx = evenSample(playIdx, cfg.sampleFrames);
  if (sampleIdx.length < 20) return { ok: false, reason: "too few gameplay frames to calibrate" };

  // PASS A — learn the item/background split, the row window, and the packing
  // geometry. All three are measured; none is carried in from an earlier phase.
  const sampleFrames = sampleIdx.map((i) => load(bandPaths[i]));
  const lumaSamples = [];
  for (const f of sampleFrames.slice(0, 40))
    for (let y = 0; y < f.height; y += 2)
      for (let x = 0; x < f.width; x += 2) {
        const i = (y * f.width + x) * 4;
        lumaSamples.push(0.299 * f.data[i] + 0.587 * f.data[i + 1] + 0.114 * f.data[i + 2]);
      }
  const split = itemThreshold(lumaSamples);
  if (!split.ok) return { ok: false, reason: `item/background split undecidable: ${split.reason}` };
  const threshold = Math.round(split.threshold);
  const rowAcc = new Float64Array(crop.h);
  for (const f of sampleFrames) {
    const r = brightRows(f, threshold);
    for (let y = 0; y < crop.h; y++) rowAcc[y] += r[y];
  }
  const win = rowWindow(rowAcc, cfg.rowFrac);
  const chromaSamples = [];
  for (const f of sampleFrames.slice(0, 60))
    for (let y = win.y0; y < win.y1; y += 2)
      for (let x = 0; x < f.width; x += 2) {
        const i = (y * f.width + x) * 4;
        if (0.299 * f.data[i] + 0.587 * f.data[i + 1] + 0.114 * f.data[i + 2] >= threshold)
          chromaSamples.push(chroma(f.data, i));
      }
  const csplit = otsu(chromaSamples);
  if (!csplit.ok) return { ok: false, reason: `item chroma split undecidable: ${csplit.reason}` };
  const chromaThr = Math.round(csplit.threshold);
  const maskOf = (f) => itemMask(f, { y0: win.y0, y1: win.y1, lumaThr: threshold, chromaThr });
  const need = Math.max(2, Math.round((win.y1 - win.y0) * cfg.colFrac));
  const runsOf = (f) => contentRuns(maskColumns(maskOf(f), f.width, f.height), { need });
  const geom = packingGeometry(sampleFrames.map(runsOf));
  if (!geom.ok) return { ok: false, reason: `packing geometry undecidable: ${geom.reason}` };

  // The occupancy threshold: how full a slot has to be to hold an item. Taken from
  // the bimodal split of every fill ratio the sample shows, and reported with its
  // separability so a weak split is visible rather than silently accepted.
  const maxSlots = Math.floor((crop.w - geom.x0) / geom.pitch);
  const fills = [];
  for (const f of sampleFrames) {
    const m = maskOf(f);
    for (let k = 0; k < maxSlots; k++)
      fills.push(boxFill(m, f.width, f.height, indexBox(k, geom, win, cfg.insetFrac)));
  }
  const fsplit = otsu(fills);
  // Gated on VALLEY DEPTH, not separability: a single population scores 0.64 on
  // separability, so that guard would wave through a signal with no split in it at
  // all. Occupancy is the measurement every rule downstream is built on; if the fill
  // ratios have no floor between them, the honest output is a refusal.
  if (!fsplit.ok || fsplit.valleyDepth < 0.6)
    return {
      ok: false,
      reason: `slot occupancy undecidable: fill ratios show no bimodal split (valley depth ${fsplit.valleyDepth?.toFixed?.(3)}, separability ${fsplit.separation?.toFixed?.(3)})`,
    };
  const fillThr = fsplit.threshold;

  // PASS B — every frame: which indices are filled, what each looks like, and one
  // signal per screen component so "what else changed at that moment" is answerable.
  const small0 = load(smallPaths[0]);
  const smallSize = { width: small0.width, height: small0.height };
  const compBoxes = gameplay.components.map((c) => ({
    id: c.id,
    type: c.type,
    box: normToPx(c.box, smallSize),
  }));
  const frames = [];
  let prevComp = null;
  for (let i = 0; i < bandPaths.length && i < smallPaths.length; i++) {
    const bf = load(bandPaths[i]);
    const bm = maskOf(bf);
    const filled = [];
    for (let k = 0; k < maxSlots; k++)
      if (boxFill(bm, bf.width, bf.height, indexBox(k, geom, win, cfg.insetFrac)) >= fillThr)
        filled.push(k);
    const desc = filled.map((k) =>
      cellDescriptor(bf, indexBox(k, geom, win, cfg.insetFrac)).map(Math.round),
    );
    const sf = load(smallPaths[i]);
    const sm = highPassMask(sf, { radius: 8, tol: 16 });
    const comp = {};
    const compDelta = {};
    for (const c of compBoxes) {
      let ink = 0;
      let ch = 0;
      for (let y = c.box.y; y < c.box.y + c.box.h; y++)
        for (let x = c.box.x; x < c.box.x + c.box.w; x++) {
          const k = y * sf.width + x;
          if (sm[k]) ink++;
          if (prevComp && sm[k] !== prevComp[k]) ch++;
        }
      comp[c.id] = ink;
      compDelta[c.id] = ch;
    }
    prevComp = sm;
    frames.push({ i, tS: atS(i), inPlay: inSpans(atS(i), spans), filled, desc, comp, compDelta });
  }

  // PASS C — the container's own borders, read from the region AT REST. This is the
  // second, independent reading of capacity; it is measured here and compared in the
  // inference layer, so a disagreement is reported rather than resolved silently.
  const emptyIdx = frames.filter((f) => f.inPlay && f.filled.length === 0).map((f) => f.i);
  const observedMax = Math.max(0, ...frames.filter((f) => f.inPlay).map((f) => f.filled.length));
  let capacity = { ok: false, reason: `only ${emptyIdx.length} frames showed the region empty` };
  if (emptyIdx.length >= 20) {
    const restFrames = evenSample(emptyIdx, 81).map((i) => load(bandPaths[i]));
    const median = temporalMedian(restFrames, win);
    const energy = columnEdgeEnergy(median);
    const devSplit = otsu(Array.from(energy));
    const extent = containerExtent(energy, {
      x0: geom.x0,
      rightmostItemX: geom.x0 + (observedMax - 1) * geom.pitch + geom.itemWidth,
      threshold: devSplit.ok ? devSplit.threshold : 10,
    });
    capacity = {
      ...capacityReadings({ observedMax, extent, geometry: geom, x0: geom.x0 }),
      restFrames: restFrames.length,
      deviationThreshold: devSplit.ok ? Number(devSplit.threshold.toFixed(2)) : null,
    };
  }

  const result = {
    ok: true,
    phase: "state-trace",
    video,
    fps: cfg.fps,
    capacity,
    band: {
      crop,
      rowWindow: win,
      lumaThreshold: threshold,
      lumaSeparation: Number(split.separation.toFixed(3)),
      lumaValleyDepth: Number(split.valleyDepth.toFixed(3)),
      chromaThreshold: chromaThr,
      chromaSeparation: Number(csplit.separation.toFixed(3)),
      chromaValleyDepth: Number(csplit.valleyDepth.toFixed(3)),
      fillThreshold: Number(fillThr.toFixed(3)),
      fillSeparation: Number(fsplit.separation.toFixed(3)),
      fillValleyDepth: Number(fsplit.valleyDepth.toFixed(3)),
      maxSlots,
    },
    geometry: geom,
    components: compBoxes.map((c) => ({ id: c.id, type: c.type })),
    frameCount: frames.length,
    gameplayFrames: frames.filter((f) => f.inPlay).length,
    frames,
    tracedAt: new Date().toISOString(),
  };
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(result));
  }
  return result;
}
