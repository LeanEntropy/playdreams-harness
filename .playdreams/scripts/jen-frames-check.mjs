#!/usr/bin/env node
// jen-frames-check — measure an animation before it ships: frame order (numeric, gaps, duplicates),
// the loop seam of a chosen window (or --suggest the tightest closing windows), and optional drift
// alignment (--align) of a frame folder or a generated grid sheet, with before/after spreads, and
// the motion profile (jen-frames-motion.mjs): per-frame figure bbox + centroid, amplitude, and the
// loop-closure distance, graded against --max-loop-gap / --loop-gap-ratio when a window is given.
// Missing or unreadable frames are unverifiable, never a pass.
//   node .playdreams/scripts/jen-frames-check.mjs --frames <dir> [--in N --out M] [--suggest] [--min-len 6]
//     [--max-loop-gap 8] [--loop-gap-ratio 2] [--profile-json out.json] [--no-profile]
//   node .playdreams/scripts/jen-frames-check.mjs --frames <dir> --align <outDir> [--rows all|each] [--airborne-rows 1,3]
//   node .playdreams/scripts/jen-frames-check.mjs --sheet <png> --grid CxR --align <out.png> [--airborne-rows 1]
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { applyAlignment, planAlignment } from "./jen-frames-align.mjs";
import { packSheet } from "./jen-frames-atlas.mjs";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import {
  LOOP_GAP_RATIO,
  MAX_LOOP_GAP_PX,
  motionProfile,
  motionVerdict,
} from "./jen-frames-motion.mjs";
import {
  firstFrameDiverges,
  orderCheck,
  seamCheck,
  suggestWindows,
  thumb,
} from "./jen-frames-seam.mjs";
import { cropRgba } from "./jen-remove-bg.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { line, merge, report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "jen-frames-check";

export function sliceSheet(img, cols, rows) {
  const cw = Math.floor(img.width / cols);
  const ch = Math.floor(img.height / rows);
  const cells = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      cells.push(
        cropRgba(
          img.data,
          img.width,
          img.height,
          { minX: c * cw, minY: r * ch, maxX: c * cw + cw - 1, maxY: r * ch + ch - 1 },
          0,
        ),
      );
  return cells;
}

export function checkFrames({
  names,
  frames,
  inFrame,
  outFrame,
  suggest = false,
  minLen = 6,
  profile = true,
  maxLoopGapPx = MAX_LOOP_GAP_PX,
  loopGapRatio = LOOP_GAP_RATIO,
}) {
  const n = frames.length;
  const o = orderCheck(names);
  const problems = [
    ...o.gaps.map(([a, b]) => `gap ${a}..${b}`),
    ...o.duplicates.map((d) => `duplicate ${d}`),
    ...o.nonNumeric.map((x) => `unnumbered ${x}`),
  ];
  const parts = [
    problems.length
      ? verdict({
          status: "fail",
          checked: n,
          of: n,
          unit: "frame(s)",
          subject: "order",
          reason: problems.join("; "),
        })
      : verdict({ status: "pass", checked: n, of: n, unit: "frame(s)", subject: "order" }),
  ];
  const thumbs = frames.map((f) => thumb(f));
  if (inFrame && outFrame) {
    const s = seamCheck(thumbs, { inFrame, outFrame });
    const detail = `seam ${s.seam.toFixed(4)} vs in-window baseline ${s.baseline.toFixed(4)} (ratio ${s.ratio.toFixed(2)})${s.moving ? "" : "; near-static window, also compare first and last frame by eye"}`;
    parts.push(
      s.closes
        ? verdict({
            status: "pass",
            checked: 1,
            of: 1,
            unit: "window(s)",
            subject: `seam ${inFrame}..${outFrame}`,
            detail,
          })
        : verdict({
            status: "fail",
            checked: 1,
            of: 1,
            unit: "window(s)",
            subject: `seam ${inFrame}..${outFrame}`,
            reason: `the wrap pops: ${detail}`,
          }),
    );
  }
  const suggestions = suggest ? suggestWindows(thumbs, { minLen }) : [];
  if (firstFrameDiverges(thumbs))
    console.error(
      `[${TOOL}] frame 1 diverges from the rest (re-rendered input still?): keep it out of the loop window`,
    );
  let motion = null;
  if (profile) {
    const loop = Boolean(inFrame && outFrame);
    motion = motionProfile(loop ? frames.slice(inFrame - 1, outFrame) : frames);
    const subject = loop ? `motion ${inFrame}..${outFrame}` : "motion";
    parts.push(motionVerdict(motion, { loop, maxLoopGapPx, loopGapRatio, subject }));
  }
  return { parts, suggestions, motion };
}

function align(frames, rows, airborneRows) {
  const plan = planAlignment(frames, { rows, airborneRows });
  const r = plan.report;
  const detail = `centre spread ${r.centerSpreadBefore} -> ${r.centerSpreadAfter}px, baseline spread ${r.baselineSpreadBefore} -> ${r.baselineSpreadAfter}px`;
  const ok = r.centerSpreadAfter <= 1 && r.baselineSpreadAfter <= 2 && !plan.empty.length;
  const n = frames.length;
  const v = ok
    ? verdict({ status: "pass", checked: n, of: n, unit: "frame(s)", subject: "alignment", detail })
    : verdict({
        status: "fail",
        checked: n,
        of: n,
        unit: "frame(s)",
        subject: "alignment",
        reason: `${detail}${plan.empty.length ? `; empty frame(s) ${plan.empty.join(", ")}` : ""}`,
      });
  return { v, aligned: applyAlignment(frames, plan.shifts) };
}

function main(argv) {
  const flag = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : undefined);
  const airborne = (flag("--airborne-rows") ?? "")
    .split(",")
    .filter(Boolean)
    .map((s) => Number(s) - 1);
  const grid = /^(\d+)x(\d+)$/.exec(flag("--grid") ?? "");
  let names = [];
  let frames = [];
  let rows = null;
  const source = flag("--sheet") ?? flag("--frames");
  if (!source || (flag("--sheet") && !grid))
    return report(
      TOOL,
      verdict({
        status: "fail",
        unit: "frame(s)",
        reason: "usage: --frames <dir> | --sheet <png> --grid CxR",
      }),
    );
  // Missing or unreadable input is unverifiable: nothing was looked at, so nothing can pass.
  if (!existsSync(source))
    return report(TOOL, unverifiable(`${source} does not exist`, { unit: "frame(s)" }));
  let reading = source;
  try {
    if (flag("--sheet")) {
      const [cols, nrows] = [Number(grid[1]), Number(grid[2])];
      frames = sliceSheet(decodePng(readFileSync(flag("--sheet"))), cols, nrows);
      names = frames.map((_, i) => `cell_${i + 1}`);
      rows = Array.from({ length: nrows }, (_, r) =>
        Array.from({ length: cols }, (_, c) => r * cols + c),
      );
    } else {
      const paths = listFrames(flag("--frames"));
      names = paths;
      frames = paths.map((p) => {
        reading = p;
        return decodePng(readFileSync(p));
      });
      rows = flag("--rows") === "each" ? frames.map((_, i) => [i]) : [frames.map((_, i) => i)];
    }
  } catch (e) {
    return report(
      TOOL,
      unverifiable(`${reading} is unreadable: ${e.message}`, { unit: "frame(s)" }),
    );
  }
  if (!frames.length)
    return report(TOOL, unverifiable(`no .png frames in ${source}`, { unit: "frame(s)" }));
  const inFrame = flag("--in") ? Number(flag("--in")) : undefined;
  const outFrame = flag("--out") ? Number(flag("--out")) : undefined;
  const { parts, suggestions, motion } = checkFrames({
    names,
    frames,
    inFrame,
    outFrame,
    suggest: argv.includes("--suggest"),
    minLen: Number(flag("--min-len") ?? 6),
    profile: !argv.includes("--no-profile"),
    maxLoopGapPx: Number(flag("--max-loop-gap") ?? MAX_LOOP_GAP_PX),
    loopGapRatio: Number(flag("--loop-gap-ratio") ?? LOOP_GAP_RATIO),
  });
  if (motion && flag("--profile-json"))
    writeFileSync(flag("--profile-json"), `${JSON.stringify({ names, ...motion }, null, 2)}\n`);
  for (const s of suggestions)
    console.log(
      `[${TOOL}] suggest --in ${s.inFrame} --out ${s.outFrame} (ratio ${s.ratio.toFixed(2)}, ${s.outFrame - s.inFrame + 1} frames)`,
    );
  if (flag("--align")) {
    const { v, aligned } = align(frames, rows, airborne);
    parts.push(v);
    const dest = flag("--align");
    if (flag("--sheet")) {
      const opts = { name: "aligned", fps: 12, loop: true, maxColumns: Number(grid[1]) };
      const { sheet, contract } = packSheet(aligned, opts);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, encodePng(sheet));
      const json = { ...contract, source: "jen-frames-check" };
      writeFileSync(dest.replace(/\.png$/i, ".sheet.json"), `${JSON.stringify(json, null, 2)}\n`);
    } else {
      mkdirSync(dest, { recursive: true });
      for (const [i, f] of aligned.entries())
        writeFileSync(join(dest, `f_${String(i + 1).padStart(3, "0")}.png`), encodePng(f));
    }
  }
  for (const p of parts) console.log(line(TOOL, p));
  return report(TOOL, merge(parts, { unit: "check(s)" }));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
