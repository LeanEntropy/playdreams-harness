#!/usr/bin/env node
// footage-reference-layout — THE VISUAL-ANALYSIS PHASE. It runs BEFORE template
// matching and produces the reference layout every later step is measured against.
//
// WHY IT EXISTS. The first pass through this pipeline ran match-template.mjs first,
// inherited the template's entire presentation, and had no reference layout to check
// it against: it shipped a countdown timer the reference game does not have, a tray
// on the wrong edge with the wrong capacity, and no gate noticed — because nothing
// in the harness had ever looked at the reference video's UI.
//
// THE ALGORITHM (the director's, implemented literally):
//   1. capture a still of every distinct screen state — gameplay, menus, popups;
//   2. break each screen into components with bounding boxes;
//   3. use the VIDEO to work out what changes each component and what it changes;
//   4. emit normalized boxes, a typed guess, its evidence, its confidence, a count
//      for countable components, and EXPLICIT ABSENCES.
//
// CONSTRAINTS HELD. ffmpeg is the only binary; frames stay inside this process and
// only compact JSON plus a handful of stills leave it; every measurement is taken
// through execFileSync/spawnSync with an argument array, never a shell pipe.
//
// CLI: node footage-reference-layout.mjs --video <path> [--out <json>] [--work <dir>]
//      [--fps 5] [--width 240]
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CAUSAL_DEFAULTS,
  classifyComponent,
  componentSignals,
  findAbsences,
  idleWindows,
  markMirrorPairs,
  stepEvents,
} from "./footage-causal.mjs";
import { cropFrame, edgeBarBox } from "./footage-pixels.mjs";
import {
  boxColumnFillProfile,
  boxMeanLuma,
  closeMask,
  createStructureAccumulator,
  highPassMask,
  maskCount,
  maskDiff,
  normalizeBox,
  scaleBox,
  unionMask,
  xyCut,
} from "./footage-regions.mjs";
import { representativeFrame, screenRole, signature, stillArgs } from "./footage-screens.mjs";
// A36: the inventory carries a scroll estimate; a detected scroll makes the screen count unusable.
import { buildScreens, screenCounts } from "./footage-scroll.mjs";
import { countSlots, innerBox } from "./footage-slots.mjs";
import { mediaInfoArgs, parseMediaInfo, parseSceneCuts, sceneScoreArgs } from "./footage-spans.mjs";
import { ffmpegPreflight, listFrames } from "./jen-frames-ffmpeg.mjs";
import { execFileSync, spawnSync } from "./lib/env-child.mjs";
import { REFERENCE_DIR } from "./paths.mjs";

export const REFERENCE_LAYOUT = `${REFERENCE_DIR}/reference-layout.json`;
export const LAYOUT_DEFAULTS = {
  fps: 5, // analysis sampling rate; a 1s timer tick needs >= 2
  width: 240, // analysis frame width; boxes are normalized, so this is precision, not units
  cfrFps: 24, // CFR normalisation target (the source is VFR and its timestamps lie)
  hpRadius: 10, // high-pass local-mean radius, in analysis pixels
  hpTol: 16, // and the luma contrast that counts as an edge
  closeRx: 3, // close horizontally to fuse glyphs into a readout...
  closeRy: 1, // ...but barely vertically: the 1-2px row gaps ARE the layout
  minAreaFrac: 0.0008, // component floor, as a fraction of the frame
  persistFrac: 0.5, // masked in this share of frames = persistent chrome
  activityFrac: 0.3, // flipping in this share of intervals = a live region (0.12 bled
  // a score's glow halo down into the shelf below it and fused the two)
  inkTol: 22, // luma distance from a box's OWN modal level that counts as an item
};

// ffmpeg prints its banner on stderr and metadata on stdout, and exits 0 or not
// depending on the build. BOTH streams are always captured and concatenated.
export function runFfmpeg(bin, args) {
  const r = spawnSync(bin, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
}

export function cfrArgs({ video, out, fps }) {
  return ["-y", "-i", video, "-vf", `fps=${fps}`, "-fps_mode", "cfr", "-an", out];
}

// argv for the scaled analysis frame set. Scaled DOWN on purpose: layout is a
// normalized-coordinate question, and a quarter-width frame makes a 162-second
// clip's statistics cheap without moving a box boundary by half a percent.
export function analysisFramesArgs({ video, fps, width, outDir }) {
  return ["-y", "-i", video, "-vf", `fps=${fps},scale=${width}:-2`, join(outDir, "a_%05d.png")];
}

// Sample `n` evenly spaced entries — used for the crop probe and the slot scan.
export function evenSample(items, n) {
  if (items.length <= n) return [...items];
  const out = [];
  for (let i = 0; i < n; i++) out.push(items[Math.round((i * (items.length - 1)) / (n - 1))]);
  return [...new Set(out)];
}

// Scaling an analysis-resolution box back to capture pixels rounds outward; a crop
// rectangle one pixel past the source is a hard ffmpeg failure, so clamp.
export function clampToFrame(box, { width, height }) {
  const x = Math.max(0, Math.min(width - 1, box.x));
  const y = Math.max(0, Math.min(height - 1, box.y));
  return { x, y, w: Math.min(box.w, width - x), h: Math.min(box.h, height - y) };
}

// One frame's structure mask: high-pass, then closed horizontally so a row of
// glyphs reads as one readout while the 1-2 pixel row gaps that ARE the layout
// survive.
export function frameMask(frame, cfg) {
  return closeMask(
    highPassMask(frame, { radius: cfg.hpRadius, tol: cfg.hpTol }),
    frame.width,
    frame.height,
    {
      rx: cfg.closeRx,
      ry: cfg.closeRy,
    },
  );
}

// The COMPONENTS of one screen: the XY-cut of its persistence+activity structure
// mask, with slivers dropped.
export function screenComponents(structure, width, height, cfg) {
  const minArea = Math.max(8, Math.round(width * height * cfg.minAreaFrac));
  return xyCut(structure, width, height, cfg).filter(
    (b) => b.area >= minArea && b.h >= 4 && b.w >= 4,
  );
}

// The whole phase, wired.
export async function analyzeReferenceLayout({ video, workDir, out, opts = {} } = {}) {
  const cfg = { ...LAYOUT_DEFAULTS, ...opts };
  const pre = ffmpegPreflight();
  if (!pre.ok) return { ok: false, reason: pre.reason, hint: pre.hint };
  if (!existsSync(video)) return { ok: false, reason: `video not found: ${video}` };
  const { decodePng } = await import("./png-codec.mjs");
  mkdirSync(workDir, { recursive: true });
  const info = parseMediaInfo(runFfmpeg(pre.bin, mediaInfoArgs(video)));
  if (!(info.durationS > 0)) return { ok: false, reason: "ffmpeg reported no duration" };

  // 1. CFR normalise, then take every later measurement against the normalised file.
  const cfr = join(workDir, "cfr.mp4");
  if (!existsSync(cfr))
    execFileSync(pre.bin, cfrArgs({ video, out: cfr, fps: cfg.cfrFps }), { stdio: "ignore" });
  const framesDir = join(workDir, "analysis");
  mkdirSync(framesDir, { recursive: true });
  if (!listFrames(framesDir).length)
    execFileSync(
      pre.bin,
      analysisFramesArgs({ video: cfr, fps: cfg.fps, width: cfg.width, outDir: framesDir }),
      {
        stdio: "ignore",
      },
    );
  const paths = listFrames(framesDir);
  if (paths.length < 4)
    return { ok: false, reason: `only ${paths.length} analysis frames extracted` };
  const load = (p) => decodePng(readFileSync(p));
  const atS = (i) => Number((i / cfg.fps).toFixed(3));

  // 2. Crop (letterbox/pillarbox) from a probe set; every frame is then cropped.
  const probe = evenSample(paths, 12).map(load);
  const crop = edgeBarBox(probe);
  const cut = (f) => (crop && !crop.degenerate ? cropFrame(f, crop) : f);
  const dims = cut(probe[0]);
  const toFull = (info.width ?? cfg.width) / dims.width;

  // 3. Screen inventory: a base screen defined by the ABSENCE of local deviation,
  //    plus every deviation run split by ffmpeg's scene cuts and clustered.
  const sigs = paths.map((p) => signature(cut(load(p))));
  const cuts = parseSceneCuts(
    runFfmpeg(pre.bin, sceneScoreArgs({ video: cfr, threshold: opts.sceneThreshold ?? 0.3 })),
  );
  const {
    screens: kept,
    transient,
    deviation,
  } = buildScreens({
    sigs,
    fps: cfg.fps,
    durationS: info.durationS,
    sceneCuts: cuts,
    opts,
  });

  const screens = [];
  for (const sc of kept) {
    // 4. PASS A — accumulate the screen's structure over ALL its frames. One still
    //    is not enough: whether two rows are separated must not depend on which
    //    frame happened to be picked.
    const rep = representativeFrame(sc, sigs, cfg.fps);
    const acc = createStructureAccumulator(dims.width, dims.height);
    let repMask = null;
    for (const i of sc.frames) {
      const m = frameMask(cut(load(paths[i])), cfg);
      acc.add(m);
      if (i === rep.frame) repMask = m;
    }
    // The representative frame alone fragments nothing but shows only what was on
    // screen at that instant; the persistence/activity accumulation alone shreds the
    // board, whose tiles are individually transient. The UNION is the layout: one
    // typical frame's solid regions, plus everything that reliably persists or moves.
    const structure = unionMask(repMask, acc.finish(cfg).mask);
    const boxes = screenComponents(structure, dims.width, dims.height, cfg);

    // 5. PASS B — every box's structural occupancy and frame-to-frame change.
    const series = boxes.map(() => []);
    let prev = null;
    for (const i of sc.frames) {
      const f = cut(load(paths[i]));
      const m = frameMask(f, cfg);
      boxes.forEach((b, k) => {
        series[k].push({
          atS: atS(i),
          mean: Number(boxMeanLuma(f, b).toFixed(2)),
          ink: maskCount(m, f.width, b),
          diff: prev ? maskDiff(prev, m, f.width, b) : 0,
        });
      });
      prev = m;
    }

    // 6. The play area is the ACTION SOURCE, so it is settled before anything is
    //    correlated against it: largest box, changing in most frame intervals.
    const areaFrac = (b) => (b.w * b.h) / (dims.width * dims.height);
    let playIdx = -1;
    for (let k = 0; k < boxes.length; k++) {
      if (areaFrac(boxes[k]) < CAUSAL_DEFAULTS.playAreaMinArea) continue;
      const rate =
        series[k].filter((s) => s.diff > CAUSAL_DEFAULTS.diffTol).length /
        Math.max(1, series[k].length - 1);
      if (
        rate >= CAUSAL_DEFAULTS.playAreaMinRate &&
        (playIdx < 0 || areaFrac(boxes[k]) > areaFrac(boxes[playIdx]))
      )
        playIdx = k;
    }
    const board = playIdx >= 0 ? series[playIdx] : [];
    const actionEvents = board.filter((s) => s.diff > CAUSAL_DEFAULTS.diffTol).map((s) => s.atS);
    const boardInkTol = Math.max(8, Math.max(1, ...board.map((s) => s.ink)) * 0.012);
    const clearEvents = board.length ? stepEvents(board, "ink", boardInkTol).down : [];
    // Idle windows are computed PER OCCURRENCE. Concatenating the whole screen's
    // span instead counts the popups that interrupted it as "action-free time" —
    // which would hand a false autonomy score to every component on the screen.
    const idles = sc.occurrences.flatMap((o) =>
      idleWindows(
        actionEvents.filter((t) => t >= o.startS && t < o.endS),
        { startS: o.startS, endS: o.endS },
      ),
    );
    // Slot profiles are taken STREAMING over every frame of the screen: a shelf is
    // only briefly full, and a 120-frame subsample of 711 missed the fullest moment
    // and under-reported a four-slot tray as three.
    const slotScan = (box) => {
      const inner = innerBox(box);
      const profiles = [];
      for (const i of sc.frames)
        profiles.push({
          atS: atS(i),
          profile: boxColumnFillProfile(cut(load(paths[i])), inner, { tol: cfg.inkTol }),
        });
      return countSlots({ inner, profiles });
    };

    // 7. Type every component from its behaviour, never from where it sits. A tray
    //    verdict must then be CONFIRMED countable, or it is retracted and retyped.
    const ctx = { actionEvents, clearEvents, idles, fps: cfg.fps, opts };
    const comps = boxes.map((b, k) => {
      const comp = {
        series: series[k],
        box: normalizeBox(b, dims.width, dims.height),
        isPlayArea: k === playIdx,
      };
      const sig = componentSignals(comp, ctx);
      let verdict = classifyComponent(comp, sig, ctx);
      let slots = null;
      if (verdict.type === "tray-shelf") {
        slots = slotScan(b);
        if (!slots.countable)
          verdict = classifyComponent(comp, sig, { ...ctx, suppress: ["tray-shelf"] });
        else verdict = classifyComponent({ ...comp, slots }, sig, ctx);
      }
      return {
        id: `${sc.id}-c${String(k + 1).padStart(2, "0")}`,
        box: comp.box,
        boxPx: scaleBox(b, toFull),
        ...verdict,
        count: slots?.countable ? slots : undefined,
        countRejected: slots && !slots.countable ? slots.evidence : undefined,
        signals: sig,
      };
    });
    markMirrorPairs(comps);

    const role = screenRole(sc, { durationS: info.durationS });
    screens.push({
      id: sc.id,
      role: role.role,
      roleEvidence: role.why,
      occurrences: sc.occurrences,
      totalS: sc.totalS,
      frameCount: sc.frameCount,
      still: { atS: atS(rep.frame), path: null },
      board: {
        actionEvents: actionEvents.length,
        clearEvents: clearEvents.length,
        idleWindows: idles.length,
      },
      components: comps,
      absences: findAbsences(comps),
    });
  }

  // 8. One full-resolution still per screen — the artefacts a human reviews.
  const bars = crop?.bars ?? {};
  const cropFull =
    crop && !crop.degenerate && bars.top + bars.bottom + bars.left + bars.right > 0
      ? clampToFrame(scaleBox(crop, toFull), info)
      : null;
  // Stale stills from a previous run are worse than none: the directory is the
  // human-facing inventory, and a leftover screen-27 from an older segmentation
  // reads as a screen this analysis found.
  const stillsDir = join(dirname(out ?? REFERENCE_LAYOUT), "screens");
  mkdirSync(stillsDir, { recursive: true });
  for (const f of readdirSync(stillsDir))
    if (/^screen-.*\.png$/.test(f)) rmSync(join(stillsDir, f));
  for (const sc of screens) {
    const p = join(stillsDir, `${sc.id}-${sc.role}.png`);
    execFileSync(pre.bin, stillArgs({ video: cfr, atS: sc.still.atS, out: p, crop: cropFull }), {
      stdio: "ignore",
    });
    sc.still.path = p;
  }

  return {
    ok: true,
    phase: "visual-analysis",
    video,
    source: info,
    captureSize: { w: info.width, h: info.height },
    coordinateSpace:
      "normalized 0..1 of the cropped capture; absolute device pixels are NOT recoverable from a screen recording",
    analysis: {
      fps: cfg.fps,
      frames: paths.length,
      analysisSize: { w: dims.width, h: dims.height },
      crop,
      deviation,
    },
    counts: screenCounts(screens.length, transient.length, deviation.scroll),
    transient: transient.map((t) => ({ id: t.id, totalS: t.totalS, occurrences: t.occurrences })),
    screens,
    analyzedAt: new Date().toISOString(),
  };
}

// Schema-level validation of the artifact: every box normalized and inside the
// frame, every component typed with evidence, every screen carrying a still and an
// explicit absence list.
export function validateReferenceLayout(doc) {
  const errors = [];
  if (!doc?.screens?.length)
    errors.push("no screens — a reference layout with no screen state is not a layout");
  for (const sc of doc?.screens ?? []) {
    if (!sc.still?.path) errors.push(`${sc.id}: no representative still`);
    if (!Array.isArray(sc.absences))
      errors.push(`${sc.id}: absences must be recorded explicitly, even when empty`);
    for (const c of sc.components ?? []) {
      const b = c.box ?? {};
      for (const k of ["x", "y", "w", "h"])
        if (!(b[k] >= 0 && b[k] <= 1))
          errors.push(`${c.id}: box.${k} (${b[k]}) is not a normalized 0..1 coordinate`);
      if (b.x + b.w > 1.0001 || b.y + b.h > 1.0001)
        errors.push(`${c.id}: box runs outside the frame`);
      if (!c.type) errors.push(`${c.id}: untyped component`);
      if (!c.evidence) errors.push(`${c.id}: typed "${c.type}" with no evidence`);
      if (!(c.confidence >= 0 && c.confidence <= 1))
        errors.push(`${c.id}: confidence out of range`);
    }
  }
  return { ok: errors.length === 0, errors };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : d;
  };
  const video = flag("video");
  if (!video) {
    console.error("[X] --video <path> is required");
    process.exit(1);
  }
  const out = flag("out", REFERENCE_LAYOUT);
  const res = await analyzeReferenceLayout({
    video,
    workDir: flag("work", `${REFERENCE_DIR}/layout-work`),
    out,
    opts: {
      fps: Number(flag("fps", LAYOUT_DEFAULTS.fps)),
      width: Number(flag("width", LAYOUT_DEFAULTS.width)),
    },
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(res, null, 2)}\n`);
  const check = res.ok ? validateReferenceLayout(res) : { ok: false, errors: [res.reason] };
  console.log(`${check.ok ? "[V]" : "[X]"} reference layout -> ${out}`);
  for (const e of check.errors) console.error(`    ${e}`);
  process.exit(check.ok ? 0 : 1);
}
