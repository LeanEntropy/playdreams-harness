#!/usr/bin/env node
// Sweep reference footage at native frame rate and keep only FULLY UNOCCLUDED tile faces.
//
//   node .playdreams/scripts/footage-unoccluded-sweep.mjs --clip <a.mp4> --clip <b.mp4> \
//        [--band <y0>:<y1>] [--name <id>] [--out <json>] [--faces <dir>] \
//        [--join 0.11] [--w-col 0.0016] [--min-members 6] [--sample-target 6000]
//
// WHY THIS IS A COMMITTED SCRIPT. The 42 tile faces in the first proof build were produced
// by an ad-hoc sweep that was never committed, so the failure could not be caught by reading
// code — it had to be reverse-engineered from pixels. Whatever produces art at scale is a
// committed script with a recorded invocation.
// Source: the 2026-08-09 visual-comparison report, §"One process change worth making".
//
// THE OCCLUSION TEST, in full (that report's §C.5). Per frame, over the board band:
//  0. Label every 4-connected region of tile-face cream. Abutting tiles do NOT merge: each
//     face is drawn with its own outline and green side rim, so four touching tiles yield
//     four components, not one.
//  1. The full face size (W,H) is per LEVEL, not global — the board auto-scales to the layout
//     (measured 88x104, 97x116, 109x131). W,H is the modal component bbox over a +/-MODE_WINDOW
//     frame window, which stays inside one level. This makes the test self-calibrating.
//  2. A component is FULLY UNOCCLUDED iff all three hold:
//     (a) bbox within SIZE_TOL of (W,H). An overlapping tile clips the cream: a covered tile
//         yields 36x116 where a free one yields 97x116.
//     (b) dark pixels inside the bbox <= DARK_MAX. An occluder lays its edge and drop shadow
//         across the face. (a) alone cannot see a CORNER occluder — the visible remainder is
//         an L-shape that still spans both extremes.
//     (c) foreign cream inside the bbox <= FOREIGN_MAX, where foreign means cream belonging to
//         another component WHOSE BBOX DOES NOT NEST INSIDE THIS ONE.
//  3. Abutting tiles on the same layer are NOT occlusion: the neighbour lies outside this
//     component's bbox, so none of the three fires.
//
// THE NESTING CLAUSE IN (c) IS LOAD-BEARING, NOT COSMETIC. The first version of this sweep
// counted "cream that is not mine", full stop. But 中 白 西 四 五 draw strokes that ENCLOSE a
// pocket of cream, and an enclosed pocket is a separate component — so exactly the glyphs the
// build got wrong were the ones the test threw out as occluded (中 scored 3.9% foreign while
// sitting on top of the stack with nothing above it). Nesting separates an enclosed pocket
// (contained) from an overlapping tile (never contained, since equal-size faces cannot nest).
// Without the clause the sweep returns 23,649 instances and no 中/白/西/四/五 at all; with it,
// 47,499 and all of them. footage-unoccluded-sweep.test.mjs pins both halves.
//
// Pure Node plus ffmpeg/ffprobe on PATH. Frames are streamed out of one `ffmpeg -f rawvideo`
// pipe per clip and discarded — nothing is written to disk unless --out/--faces ask for it.

import "./lib/script-run.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync, spawn } from "./lib/env-child.mjs";

// --- the occlusion test's constants, all cited to the report -----------------------------

export const SIZE_TOL = 3; // +/- px on the modal face size          §C.5 2(a)
export const DARK_MAX = 0.045; // rounded-corner budget              §C.5 2(b)
export const FOREIGN_MAX = 0.01; // another tile's cream             §C.5 2(c)
export const MODE_WINDOW = 90; // frames either side, stays in-level §C.5 1
export const MODE_MIN_VOTES = 6; // too few faces on screen to trust a mode

// Candidate gate: a tile face at board scale, never a glyph stroke or a HUD blob.
export const MIN_W = 55;
export const MAX_W = 150;
export const MIN_H = 65;
export const MAX_H = 180;
export const MIN_AREA = 1200;

// Glyph descriptor: a binary ink mask plus a coarse colour term. A mean-RGB feature alone is
// dominated by the cream majority and merges every navy kanji into one cluster.
export const MASK_W = 24;
export const MASK_H = 28;
export const MASK_BYTES = MASK_W * MASK_H;
export const COL_W = 4;
export const COL_H = 5;
export const COL_BYTES = COL_W * COL_H * 3;

export const DEFAULTS = { join: 0.11, wCol: 0.0016, minMembers: 6, sampleTarget: 6000 };

// BOARD BANDS ARE FOOTAGE-DERIVED PROVENANCE, not a guess. The band is the vertical slice of
// the frame the board occupies; scanning outside it pulls tray tiles into the modal-size vote
// and corrupts the self-calibration. These two are measured off the reference clips named in the
// project's footage-provenance record. Any other capture must pass --band, and the resolved band
// plus its source is printed on every run so a wrong default is visible rather than silent.
export const BOARD_BANDS = {
  "576x1280": { y0: 270, y1: 1130, source: "reference clip 1 — Android 20:9 capture" },
  "720x1280": { y0: 250, y1: 1150, source: "reference clip 2 — desktop 16:9 debug capture" },
};

// --- pixel predicates ---------------------------------------------------------------------

export const isCream = (b, o) => b[o] > 195 && b[o + 1] > 190 && b[o + 2] > 180;

export function isDark(b, o) {
  const r = b[o];
  const g = b[o + 1];
  const bl = b[o + 2];
  const mx = Math.max(r, g, bl);
  if (mx < 70) return true;
  return mx < 150 && g >= r && g >= bl && g - r > 8;
}

// --- step 0: label every 4-connected region of cream ---------------------------------------

/**
 * @returns {{x:number,y:number,w:number,h:number,n:number}[]} index 0 is the "not cream" sentinel
 */
export function labelCream(frame, w, y0, y1, label, stack) {
  label.fill(0, y0 * w, y1 * w);
  const comps = [{ x: 0, y: 0, w: 0, h: 0, n: 0 }];
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (label[i] || !isCream(frame, i * 3)) continue;
      const id = comps.length;
      let sp = 0;
      stack[sp++] = i;
      label[i] = id;
      let minx = x;
      let maxx = x;
      let miny = y;
      let maxy = y;
      let n = 0;
      while (sp) {
        const j = stack[--sp];
        n++;
        const jx = j % w;
        const jy = (j / w) | 0;
        if (jx < minx) minx = jx;
        if (jx > maxx) maxx = jx;
        if (jy < miny) miny = jy;
        if (jy > maxy) maxy = jy;
        if (jx > 0 && !label[j - 1] && isCream(frame, (j - 1) * 3)) {
          label[j - 1] = id;
          stack[sp++] = j - 1;
        }
        if (jx < w - 1 && !label[j + 1] && isCream(frame, (j + 1) * 3)) {
          label[j + 1] = id;
          stack[sp++] = j + 1;
        }
        if (jy > y0 && !label[j - w] && isCream(frame, (j - w) * 3)) {
          label[j - w] = id;
          stack[sp++] = j - w;
        }
        if (jy < y1 - 1 && !label[j + w] && isCream(frame, (j + w) * 3)) {
          label[j + w] = id;
          stack[sp++] = j + w;
        }
      }
      comps.push({ x: minx, y: miny, w: maxx - minx + 1, h: maxy - miny + 1, n });
    }
  }
  return comps;
}

// --- step 2(b)+(c): what is inside this component's bbox that is not this component ---------

/**
 * Dark and foreign-cream pixel COUNTS inside `comps[id]`'s bbox.
 *
 * THE NESTING CLAUSE. Cream belonging to another component is foreign UNLESS that component's
 * bbox nests entirely inside this one — which is exactly what an enclosed pocket of a glyph
 * like 中 or 白 looks like. An overlapping tile never nests, because two faces of equal size
 * cannot contain one another. Delete the clause and the sweep discards the very glyphs it
 * exists to recover.
 */
export function measureBox(frame, w, label, comps, id) {
  const c = comps[id];
  let dark = 0;
  let foreign = 0;
  for (let yy = c.y; yy < c.y + c.h; yy++) {
    for (let xx = c.x; xx < c.x + c.w; xx++) {
      const i = yy * w + xx;
      const L = label[i];
      if (L === id) continue;
      if (L === 0) {
        if (isDark(frame, i * 3)) dark++;
        continue;
      }
      const o = comps[L];
      const nested = o.x >= c.x && o.y >= c.y && o.x + o.w <= c.x + c.w && o.y + o.h <= c.y + c.h;
      if (!nested) foreign++;
    }
  }
  return { dark, foreign };
}

// --- descriptors ----------------------------------------------------------------------------

export function describe(frame, w, comp) {
  const c = comp;
  const mask = new Uint8Array(MASK_BYTES);
  const acc = new Float64Array(MASK_BYTES);
  const an = new Float64Array(MASK_BYTES);
  const col = new Float64Array(COL_BYTES);
  const cn = new Float64Array(COL_W * COL_H);
  for (let yy = 0; yy < c.h; yy++) {
    const my = Math.min(MASK_H - 1, ((yy * MASK_H) / c.h) | 0);
    const cy = Math.min(COL_H - 1, ((yy * COL_H) / c.h) | 0);
    for (let xx = 0; xx < c.w; xx++) {
      const mx = Math.min(MASK_W - 1, ((xx * MASK_W) / c.w) | 0);
      const cx = Math.min(COL_W - 1, ((xx * COL_W) / c.w) | 0);
      const o = ((c.y + yy) * w + c.x + xx) * 3;
      const L = 0.299 * frame[o] + 0.587 * frame[o + 1] + 0.114 * frame[o + 2];
      acc[my * MASK_W + mx] += L;
      an[my * MASK_W + mx]++;
      const ci = cy * COL_W + cx;
      col[ci * 3] += frame[o];
      col[ci * 3 + 1] += frame[o + 1];
      col[ci * 3 + 2] += frame[o + 2];
      cn[ci]++;
    }
  }
  for (let i = 0; i < MASK_BYTES; i++) mask[i] = acc[i] / Math.max(1, an[i]) < 200 ? 1 : 0;
  const cbuf = new Uint8Array(COL_BYTES);
  for (let i = 0; i < COL_W * COL_H; i++) {
    for (let k = 0; k < 3; k++) cbuf[i * 3 + k] = col[i * 3 + k] / Math.max(1, cn[i]);
  }
  return { mask, col: cbuf };
}

// --- one frame -------------------------------------------------------------------------------

/**
 * Every tile-face candidate in one frame, with everything the occlusion test needs.
 * `d` = dark fraction of the bbox, `fg` = foreign-cream fraction of the bbox.
 */
export function scanFrame(frame, { w, y0, y1, label, stack }) {
  const comps = labelCream(frame, w, y0, y1, label, stack);
  const out = [];
  for (let id = 1; id < comps.length; id++) {
    const c = comps[id];
    if (c.w < MIN_W || c.w > MAX_W || c.h < MIN_H || c.h > MAX_H || c.n < MIN_AREA) continue;
    const { dark, foreign } = measureBox(frame, w, label, comps, id);
    const { mask, col } = describe(frame, w, c);
    out.push({
      x: c.x,
      y: c.y,
      w: c.w,
      h: c.h,
      n: c.n,
      d: +(dark / (c.w * c.h)).toFixed(4),
      fg: +(foreign / (c.w * c.h)).toFixed(4),
      mask,
      col,
    });
  }
  return out;
}

// --- step 1 + 2(a): the modal face size, then eligibility ------------------------------------

/** The modal component bbox over the +/-MODE_WINDOW frame window around `f`, or null. */
export function modalSize(frames, byFrame, recs, f) {
  const tally = new Map();
  for (const g of frames) {
    if (Math.abs(g - f) > MODE_WINDOW) continue;
    for (const i of byFrame.get(g)) {
      const r = recs[i];
      const k = `${r.w}x${r.h}`;
      tally.set(k, (tally.get(k) || 0) + 1);
    }
  }
  const ent = [...tally.entries()].map(([k, v]) => {
    const [w, h] = k.split("x").map(Number);
    return { w, h, v };
  });
  let best = null;
  for (const e of ent) {
    let v = 0;
    for (const o of ent) {
      if (Math.abs(o.w - e.w) <= SIZE_TOL && Math.abs(o.h - e.h) <= SIZE_TOL) v += o.v;
    }
    if (!best || v > best.v) best = { w: e.w, h: e.h, v };
  }
  if (!best || best.v < MODE_MIN_VOTES) return null;
  return best;
}

/**
 * Apply the whole occlusion test to one clip's candidate records.
 * @returns {{eligible:number[], fSize:number, fDark:number, fFor:number}} indices into `recs`
 */
export function selectUnoccluded(recs) {
  const byFrame = new Map();
  recs.forEach((r, i) => {
    if (!byFrame.has(r.f)) byFrame.set(r.f, []);
    byFrame.get(r.f).push(i);
  });
  const frames = [...byFrame.keys()].sort((a, b) => a - b);
  const eligible = [];
  let fSize = 0;
  let fDark = 0;
  let fFor = 0;
  for (const f of frames) {
    const best = modalSize(frames, byFrame, recs, f);
    if (!best) continue;
    for (const i of byFrame.get(f)) {
      const r = recs[i];
      if (Math.abs(r.w - best.w) > SIZE_TOL || Math.abs(r.h - best.h) > SIZE_TOL) {
        fSize++;
        continue;
      }
      if (r.d > DARK_MAX) {
        fDark++;
        continue;
      }
      if (r.fg > FOREIGN_MAX) {
        fFor++;
        continue;
      }
      eligible.push(i);
    }
  }
  return { eligible, fSize, fDark, fFor };
}

// --- glyph inventory --------------------------------------------------------------------------

export function distance(a, b, wCol) {
  let ham = 0;
  for (let i = 0; i < MASK_BYTES; i++) if (a.mask[i] !== b.mask[i]) ham++;
  let c = 0;
  for (let i = 0; i < COL_BYTES; i++) c += Math.abs(a.col[i] - b.col[i]);
  return ham / MASK_BYTES + wCol * (c / COL_BYTES);
}

/**
 * Online nearest-centroid clustering, then one medoid representative per kept cluster.
 *
 * Clustering is O(instances x clusters); 47k instances against a growing cluster list does not
 * terminate in useful time and does not need to. A tile face that appears at all appears in
 * hundreds of consecutive frames, so a stride-sampled subset carries the same glyph inventory.
 * Stride is chosen to land near sampleTarget, sampled across the whole recording rather than
 * from one stretch of it.
 */
export function clusterInstances(all, { join, wCol, minMembers, sampleTarget }) {
  const stride = Math.max(1, Math.floor(all.length / sampleTarget));
  const sample = all.filter((_, i) => i % stride === 0);
  const clusters = [];
  for (const r of sample) {
    let best = -1;
    let bd = Infinity;
    for (let k = 0; k < clusters.length; k++) {
      const d = distance(r, clusters[k].rep, wCol);
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    if (best < 0 || bd > join) clusters.push({ rep: r, n: 1, members: [r] });
    else {
      clusters[best].members.push(r);
      clusters[best].n++;
    }
  }
  clusters.sort((a, b) => b.n - a.n);
  const keep = clusters.filter((c) => c.n >= minMembers);
  const reps = keep.map((c, i) => {
    const step = Math.max(1, Math.ceil(c.members.length / 50));
    const s = c.members.filter((_, k) => k % step === 0);
    let bm = s[0];
    let bs = Infinity;
    for (const m of s) {
      let t = 0;
      for (const o of s) t += distance(m, o, wCol);
      if (t < bs) {
        bs = t;
        bm = m;
      }
    }
    return {
      i,
      count: c.n,
      clip: bm.clip,
      frame: bm.f,
      x: bm.x,
      y: bm.y,
      w: bm.w,
      h: bm.h,
      darkFrac: bm.d,
      foreignFrac: bm.fg,
      clips: [...new Set(c.members.map((x) => x.clip))].join("+"),
    };
  });
  return { stride, sampled: sample.length, clusters: clusters.length, reps };
}

// --- CLI --------------------------------------------------------------------------------------

export function parseArgs(argv) {
  const clips = [];
  const opts = { ...DEFAULTS, out: null, faces: null };
  const needClip = (flag) => {
    if (!clips.length) throw new Error(`--${flag} must follow a --clip`);
    return clips[clips.length - 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const key = a.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) throw new Error(`flag --${key} needs a value`);
    i += 1;
    switch (key) {
      case "clip":
        clips.push({ path: val });
        break;
      case "band": {
        const m = /^(\d+):(\d+)$/.exec(val);
        if (!m) throw new Error(`--band wants <y0>:<y1>, got ${val}`);
        const y0 = Number(m[1]);
        const y1 = Number(m[2]);
        if (y1 <= y0) throw new Error(`--band y1 must exceed y0, got ${val}`);
        needClip("band").band = { y0, y1, source: "--band" };
        break;
      }
      case "name":
        needClip("name").name = val;
        break;
      case "out":
        opts.out = val;
        break;
      case "faces":
        opts.faces = val;
        break;
      case "join":
        opts.join = Number(val);
        break;
      case "w-col":
        opts.wCol = Number(val);
        break;
      case "min-members":
        opts.minMembers = Number(val);
        break;
      case "sample-target":
        opts.sampleTarget = Number(val);
        break;
      default:
        throw new Error(`unknown flag --${key}`);
    }
  }
  if (!clips.length) throw new Error("at least one --clip <path> is required");
  clips.forEach((c, i) => {
    c.name ??= `clip${i + 1}`;
  });
  return { clips, ...opts };
}

/** The band to scan, or a hard error — a wrong band is silently wrong, so it is never guessed. */
export function resolveBand(w, h, override) {
  if (override) return override;
  const known = BOARD_BANDS[`${w}x${h}`];
  if (known) return known;
  throw new Error(
    `no default board band for ${w}x${h} — pass --band <y0>:<y1> (the vertical slice the board occupies)`,
  );
}

export function probeSize(path) {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height",
      "-of",
      "csv=p=0:s=x",
      path,
    ],
    { encoding: "utf8" },
  ).trim();
  const m = /^(\d+)x(\d+)/.exec(out);
  if (!m) throw new Error(`ffprobe could not read a video size from ${path}`);
  return { w: Number(m[1]), h: Number(m[2]) };
}

function scanClip(clip) {
  return new Promise((resolve, reject) => {
    const { w, h } = clip;
    const { y0, y1 } = clip.band;
    const frameBytes = w * h * 3;
    const label = new Int32Array(w * h);
    const stack = new Int32Array(w * h);
    const ff = spawn(
      "ffmpeg",
      ["-v", "error", "-i", clip.path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
      {
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    let buf = Buffer.alloc(0);
    let frameIdx = 0;
    const recs = [];
    const masks = [];
    const cols = [];
    ff.stdout.on("data", (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= frameBytes) {
        const frame = buf.subarray(0, frameBytes);
        for (const r of scanFrame(frame, { w, y0, y1, label, stack })) {
          const { mask, col, ...rest } = r;
          recs.push({ f: frameIdx, ...rest });
          masks.push(mask);
          cols.push(col);
        }
        buf = buf.subarray(frameBytes);
        frameIdx += 1;
        if (frameIdx % 500 === 0) process.stderr.write(`  ${clip.name}: ${frameIdx} frames\r`);
      }
    });
    ff.on("close", (code) =>
      code === 0 || code === null
        ? resolve({ frames: frameIdx, recs, masks, cols })
        : reject(new Error(`ffmpeg exited ${code} on ${clip.path}`)),
    );
  });
}

/** Cut one full-resolution PNG per representative, straight out of the source clip. */
function cutFaces(clip, reps, dir) {
  const want = new Map();
  for (const r of reps) {
    if (r.clip !== clip.name) continue;
    if (!want.has(r.frame)) want.set(r.frame, []);
    want.get(r.frame).push(r);
  }
  if (!want.size) return Promise.resolve(0);
  mkdirSync(dir, { recursive: true });
  const maxF = Math.max(...want.keys());
  return new Promise((resolve) => {
    const frameBytes = clip.w * clip.h * 3;
    const ff = spawn(
      "ffmpeg",
      ["-v", "error", "-i", clip.path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
      {
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    let buf = Buffer.alloc(0);
    let idx = 0;
    let cut = 0;
    ff.stdout.on("data", (ch) => {
      buf = buf.length ? Buffer.concat([buf, ch]) : ch;
      while (buf.length >= frameBytes) {
        const frame = buf.subarray(0, frameBytes);
        for (const r of want.get(idx) ?? []) {
          const raw = Buffer.alloc(r.w * r.h * 3);
          for (let y = 0; y < r.h; y++) {
            frame.copy(
              raw,
              y * r.w * 3,
              ((r.y + y) * clip.w + r.x) * 3,
              ((r.y + y) * clip.w + r.x + r.w) * 3,
            );
          }
          execFileSync(
            "ffmpeg",
            [
              "-y",
              "-v",
              "error",
              "-f",
              "rawvideo",
              "-pix_fmt",
              "rgb24",
              "-s",
              `${r.w}x${r.h}`,
              "-i",
              "-",
              `${dir}/face_${String(r.i).padStart(2, "0")}.png`,
            ],
            { input: raw },
          );
          cut += 1;
        }
        buf = buf.subarray(frameBytes);
        idx += 1;
        if (idx > maxF) {
          ff.kill("SIGKILL");
          resolve(cut);
          return;
        }
      }
    });
    ff.on("close", () => resolve(cut));
  });
}

export async function run(argv, log = console.log) {
  const opts = parseArgs(argv);
  const all = [];
  const stats = {};
  for (const clip of opts.clips) {
    const { w, h } = probeSize(clip.path);
    clip.w = w;
    clip.h = h;
    clip.band = resolveBand(w, h, clip.band);
    log(
      `${clip.name}: ${w}x${h}, board band ${clip.band.y0}..${clip.band.y1} (${clip.band.source})`,
    );
    const { frames, recs, masks, cols } = await scanClip(clip);
    const { eligible, fSize, fDark, fFor } = selectUnoccluded(recs);
    for (const i of eligible)
      all.push({ clip: clip.name, ...recs[i], mask: masks[i], col: cols[i] });
    stats[clip.name] = {
      candidates: recs.length,
      eligible: eligible.length,
      fSize,
      fDark,
      fFor,
      frames,
    };
    log(
      `${clip.name}: ${frames} frames, ${recs.length} candidates -> ${eligible.length} FULLY UNOCCLUDED`,
    );
    log(
      `   rejected: ${fSize} bbox clipped by an overlapping tile | ${fDark} occluder edge/shadow inside the face | ${fFor} another tile's cream inside the face`,
    );
  }

  const { stride, sampled, clusters, reps } = clusterInstances(all, opts);
  log(`clustering a stride-${stride} sample: ${sampled} of ${all.length} instances`);
  log(`\ntotal fully-unoccluded instances: ${all.length}`);
  log(
    `clusters at join=${opts.join}: ${clusters}; with >=${opts.minMembers} members: ${reps.length}`,
  );

  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, `${JSON.stringify({ stats, reps }, null, 1)}\n`);
    log(`wrote ${opts.out}`);
  }
  if (opts.faces) {
    let cut = 0;
    for (const clip of opts.clips) cut += await cutFaces(clip, reps, opts.faces);
    log(`cut ${cut} representative crops into ${opts.faces}`);
  }
  return { stats, reps };
}

const invokedDirectly = process.argv[1]
  ?.replaceAll("\\", "/")
  .endsWith("footage-unoccluded-sweep.mjs");
if (invokedDirectly) {
  try {
    await run(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`footage-unoccluded-sweep: ${err.message}\n`);
    process.exit(1);
  }
}
