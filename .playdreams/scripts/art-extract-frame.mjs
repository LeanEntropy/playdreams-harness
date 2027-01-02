#!/usr/bin/env node
// art-extract-frame — RUNG 1 of the art cost ladder, end to end: a region of
// reference footage in, a clean replaceable asset PNG + a sidecar JSON out.
//
//   node .playdreams/scripts/art-extract-frame.mjs --frames <dir> \
//        --region 0.42,0.89,0.17,0.08 --label button-disc \
//        --rights owner --rights-note "director's own game"
//
//   node .playdreams/scripts/art-extract-frame.mjs --batch <spec.json>
//
// Rung 1 is the cheapest rung AND the most faithful — these are the reference
// game's own pixels — but it is also the one that can quietly produce a BAKED
// crop: a tile face with its backdrop welded on — exactly the failure ("art I
// have to re-do code to separate") the ladder exists to avoid.
//
// THE DISQUALIFIER REFUSES AT THIS BOUNDARY. A region whose own measurement says
// the key cannot work ("background is not flat", "element runs to the crop edge",
// "the region is background") produces NO PNG and a NONZERO EXIT. That is the
// change the whole method turns on: the first proof build's extractor measured
// exactly those disqualifiers, wrote them into the sidecar as notes, ran anyway,
// and shipped 39 of 42 faces holding another slot's pixels.
//
//   --allow-baked-region   deliberately take the lower rung. The output is then
//                          `<label>.baked-region.png` with provenance
//                          `baked-region-from-reference-footage` and
//                          `promotable: false` — a DIFFERENT artifact under a
//                          DIFFERENT name, never an extracted isolated element,
//                          so nothing downstream can pick it up by accident.
//
// Fixing the region is the real answer, and the refusal names what to fix: pick a
// context where the element appears ISOLATED (see the reference-art-production
// skill), or drop a rung and draw it.
//
// EXTRACTION IS REFUSED WITHOUT A RIGHTS DECLARATION. Pointing this at footage of
// someone else's game is infringement; the gate makes that a deliberate act.
//
// The measurement/judgement half is art-extract.mjs (pure, unit-tested); this
// file is argv, disk and the single decode pass.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  applySeparation,
  buildSidecar,
  localContrast,
  medianPlate,
  pickBestFrame,
  plateDistance,
  resolveRegion,
  upscaleNearest,
} from "./art-extract.mjs";
import { checkRights, loadRights } from "./art-extract-rights.mjs";
import { cropFrame } from "./footage-pixels.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";

export const DEFAULT_CANDIDATES = 24;

export function parseArgs(argv) {
  const out = {
    candidates: DEFAULT_CANDIDATES,
    upscale: 1,
    separate: "auto",
    allowBakedRegion: false,
  };
  const flags = new Set(["allow-baked-region"]); // boolean; takes no value
  const wants = new Set([
    "frames",
    "region",
    "label",
    "element",
    "out",
    "separate",
    "source",
    "upscale",
    "frame",
    "candidates",
    "rights",
    "rights-note",
    "rights-file",
    "batch",
    "note",
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    if (flags.has(k)) {
      out[k.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = true;
      continue;
    }
    if (!wants.has(k)) throw new Error(`unknown flag --${k}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`--${k} needs a value`);
    i += 1;
    const camel = k.replace(/-(\w)/g, (_, c) => c.toUpperCase());
    out[camel] = k === "upscale" || k === "frame" || k === "candidates" ? Number(v) : v;
  }
  return out;
}

// "0.42,0.89,0.17,0.08" -> { x, y, w, h }. Proportions only — a value above 1 is
// device pixels, which this capture cannot recover, so resolveRegion rejects it.
export function parseRegion(s) {
  const p = String(s).split(",").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n)))
    throw new Error(`--region wants four proportions "x,y,w,h" (got ${JSON.stringify(s)})`);
  return { x: p[0], y: p[1], w: p[2], h: p[3] };
}

export function listFrames(dir) {
  const files = readdirSync(dir)
    .filter((f) => /\.png$/i.test(f))
    .sort();
  if (!files.length) throw new Error(`no PNG frames in ${dir}`);
  return files.map((f) => join(dir, f));
}

// Evenly-spaced sample of 1..n, always including both ends. Sampling (not "the
// first N") because the element's neutral instance is not near the clip's start.
export function sampleIndices(n, k) {
  if (k >= n) return Array.from({ length: n }, (_, i) => i + 1);
  const out = [];
  for (let i = 0; i < k; i += 1) out.push(1 + Math.round((i * (n - 1)) / (k - 1)));
  return [...new Set(out)];
}

// One asset spec -> the frame indices it needs. Explicit `frames` wins so a popup
// element can be pinned to the frames its screen is actually on.
function indicesFor(spec, total, fallbackCount) {
  if (Array.isArray(spec.frames) && spec.frames.length) return spec.frames;
  return sampleIndices(total, spec.candidates || fallbackCount);
}

// ONE decode pass over the union of every spec's frames, cropping each spec's
// region as the frame goes by. Decoding is ~60 ms/frame and a full frame is 2.9 MB;
// re-decoding per asset would be minutes and gigabytes.
export function collectCrops(files, specs, size) {
  const need = new Map();
  for (const s of specs) for (const i of s.indices) need.set(i, true);
  const crops = new Map(specs.map((s) => [s.label, new Map()]));
  for (const i of [...need.keys()].sort((a, b) => a - b)) {
    const frame = decodePng(readFileSync(files[i - 1]));
    if (frame.width !== size.width || frame.height !== size.height)
      throw new Error(
        `frame ${i} is ${frame.width}x${frame.height}, expected ${size.width}x${size.height}`,
      );
    for (const s of specs) {
      if (!s.indices.includes(i)) continue;
      crops.get(s.label).set(i, cropFrame(frame, s.box).data);
    }
  }
  return crops;
}

// The whole decision chain for one asset: score the candidates, pick the source
// frame, separate (or declare rectangular), upscale honestly, emit PNG + sidecar.
export function extractOne(spec, cropsByIndex, ctx) {
  const { box, label } = spec;
  const entries = [...cropsByIndex.entries()];
  const plate = medianPlate(
    entries.map(([, c]) => c),
    box.w,
    box.h,
  );
  const candidates = entries.map(([index, crop]) => ({
    index,
    timestampS: (index - 1) / ctx.fps,
    plateDistance: plateDistance(crop, plate),
    contrast: localContrast(crop, box.w, box.h),
  }));
  const best = pickBestFrame(candidates);
  // `source: "plate"` takes the temporal median instead of any single frame — the
  // only way to recover an element that is occluded in EVERY frame (an empty
  // shelf cell, a backdrop patch under drifting particles).
  const chosen = spec.source === "plate" ? plate : cropsByIndex.get(best.index);
  const { pixels, separation, classification, disqualifiers, measured, notes } = applySeparation(
    chosen,
    box,
    spec,
  );

  // THE REFUSAL, at the producing boundary. No PNG, no sidecar, nothing a later
  // stage could pick up — the region's own measurement says the key cannot work,
  // and an asset that does not exist cannot be shipped by accident.
  if (disqualifiers.length && !ctx.allowBakedRegion)
    return {
      label,
      pngPath: null,
      separation,
      classification,
      disqualifiers,
      refused: true,
      size: "-",
      sourceFrame: best.index,
      notes,
    };

  // The deliberate lower rung: a DIFFERENT artifact, under a DIFFERENT name, with a
  // DIFFERENT provenance. Never an extracted isolated element.
  const baked = disqualifiers.length > 0;
  const up = upscaleNearest(pixels, box.w, box.h, spec.upscale || 1);
  const png = encodePng({ width: up.width, height: up.height, data: Buffer.from(up.data) });
  const stem = baked ? `${label}.baked-region` : label;
  const pngPath = join(ctx.outDir, `${stem}.png`);
  writeFileSync(pngPath, png);

  const sidecar = buildSidecar({
    spec,
    best,
    box,
    out: up,
    ctx,
    sep: separation,
    meas: measured,
    notes,
    srcFile: basename(ctx.files[best.index - 1]),
  });
  sidecar.classification = classification;
  sidecar.disqualifiers = disqualifiers;
  sidecar.promotable = !baked;
  if (baked) {
    sidecar.provenance = "baked-region-from-reference-footage";
    sidecar.notPromotableBecause =
      "a source-region disqualifier fired: this file holds whatever else was inside the box, so it is not a replaceable element. Re-cut it from a context where the element appears ISOLATED, or drop a rung and draw it.";
  }
  writeFileSync(join(ctx.outDir, `${stem}.json`), `${JSON.stringify(sidecar, null, 2)}\n`);
  return {
    label,
    pngPath,
    separation,
    classification,
    disqualifiers,
    refused: false,
    size: `${up.width}x${up.height}`,
    sourceFrame: best.index,
    notes,
  };
}

function specsFrom(args) {
  if (args.batch) {
    const spec = JSON.parse(readFileSync(args.batch, "utf8"));
    return {
      framesDir: spec.frames,
      outDir: spec.out,
      assets: spec.assets,
      sourceVideo: spec.sourceVideo,
      fps: spec.fps,
    };
  }
  if (!args.label || !args.region) throw new Error("need --label and --region (or --batch)");
  return {
    framesDir: args.frames,
    outDir: args.out,
    sourceVideo: null,
    fps: 1,
    assets: [
      {
        label: args.label,
        element: args.element,
        region: parseRegion(args.region),
        separate: args.separate,
        source: args.source,
        upscale: args.upscale,
        frames: Number.isFinite(args.frame) ? [args.frame] : null,
        candidates: args.candidates,
        note: args.note,
      },
    ],
  };
}

export function run(argv) {
  const args = parseArgs(argv);
  const cfg = specsFrom(args);
  const framesDir = resolve(cfg.framesDir || args.frames || "");
  if (!framesDir || !existsSync(framesDir)) throw new Error(`--frames dir not found: ${framesDir}`);

  const rights = checkRights(loadRights(args, framesDir));
  if (!rights.ok) {
    process.stderr.write(`${rights.reason}\n`);
    return 2;
  }

  const files = listFrames(framesDir);
  const probe = decodePng(readFileSync(files[0]));
  const size = { width: probe.width, height: probe.height };
  const outDir = resolve(cfg.outDir || args.out || join(dirname(framesDir), "extracted"));
  mkdirSync(outDir, { recursive: true });

  const specs = cfg.assets.map((a) => {
    const region = a.region;
    const box = resolveRegion(region, size);
    return { ...a, region, box, indices: indicesFor(a, files.length, args.candidates) };
  });
  const crops = collectCrops(files, specs, size);

  const ctx = {
    outDir,
    files,
    size,
    fps: cfg.fps || 1,
    sourceVideo: cfg.sourceVideo ?? null,
    rights: { rights: rights.rights, declaredBy: rights.declaredBy, source: rights.source },
    allowBakedRegion: args.allowBakedRegion === true,
  };
  const results = [];
  const manifest = join(outDir, "extract-run.json");
  for (const spec of specs) {
    results.push(extractOne(spec, crops.get(spec.label), ctx));
    // Checkpoint after EVERY asset: a run killed mid-way leaves usable output and
    // a manifest that says exactly how far it got.
    writeFileSync(
      manifest,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          outDir,
          rights: ctx.rights,
          allowBakedRegion: ctx.allowBakedRegion,
          results,
        },
        null,
        2,
      )}\n`,
    );
  }
  for (const r of results)
    process.stdout.write(
      `${r.label.padEnd(24)} ${r.size.padEnd(12)} ${(r.refused ? "REFUSED" : r.separation).padEnd(12)} frame ${r.sourceFrame}\n`,
    );

  const disqualified = results.filter((r) => r.disqualifiers?.length);
  const refused = disqualified.filter((r) => r.refused);
  const emitted = results.filter((r) => !r.refused).length;
  process.stdout.write(`\n${emitted} asset(s) -> ${outDir}\n`);

  if (!disqualified.length) return 0;

  // Loud on BOTH paths. The lower rung is a decision somebody made, and it stays
  // visible in the run output as well as in the sidecar.
  for (const r of disqualified) {
    process.stderr.write(
      `\n[art-extract] ${r.refused ? "REFUSED" : "BAKED REGION"} ${r.label} — the source region disqualified itself:\n`,
    );
    for (const d of r.disqualifiers) process.stderr.write(`  - ${d.message}\n`);
  }
  if (refused.length) {
    process.stderr.write(
      `\n[art-extract] ${refused.length} asset(s) NOT written. A region whose own measurement says the key cannot work\n` +
        "  produces a baked crop — the exact defect that shipped 39 of 42 contaminated tile faces.\n" +
        "  Fix the SOURCE REGION first: enumerate the contexts the element appears in and pick the one where it is\n" +
        "  ISOLATED (separated from neighbours, unoccluded, on a flat ground). If none exists, drop a rung and draw it.\n" +
        "  To take the lower rung deliberately, re-run with --allow-baked-region: the output is then\n" +
        "  <label>.baked-region.png, provenance baked-region-from-reference-footage, promotable: false.\n",
    );
    return 1;
  }
  process.stderr.write(
    `\n[art-extract] ${disqualified.length} baked region(s) emitted under --allow-baked-region — NOT extracted elements,\n` +
      "  not promotable to a slot, and named .baked-region.png so nothing picks them up by accident.\n",
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`art-extract-frame: ${err.message}\n`);
    process.exitCode = 1;
  }
}
