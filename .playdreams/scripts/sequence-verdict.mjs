#!/usr/bin/env node
// sequence-verdict — does a candidate frame burst still behave like the APPROVED reference burst?
// Pure core + CLI. Bursts are aligned by their EVENT MARKERS, never by frame index: a cold start that
// shifts everything by 200 ms still lines up, while a sped-up animation or a node that reappears does
// not. Three judgements, all against the scenario spec's tolerances:
//   1. events — every expected event present in the candidate, in the spec's order, each within
//      `eventMs` of the reference after the shift that aligns the FIRST expected event;
//   2. frames — each reference frame is paired with the candidate frame nearest its shifted time and
//      compared per pixel: a frame fails when more than `maxDiffFraction` of its unmasked pixels move
//      more than `frameDelta` (mean RGB, 0..255). `meanDelta` reuses motion-verdict's frameDelta;
//   3. coverage — fewer than half the reference frames paired is UNVERIFIABLE, not a pass.
// An empty or blank burst on either side is unverifiable; a reference lacking an expected event is
// unverifiable (the reference is broken, not the candidate). Masks are fractions of the frame and
// each needs a written justification (lib/feature-scenario.mjs refuses one without).
//
// Time base: with `fixedFps`, an item's time is frame * 1000 / fps (deterministic game time); else
// its wall-clock `tMs`.
//
//   node .playdreams/scripts/sequence-verdict.mjs --candidate <burst.json> --reference <burst.json>
//        --scenario <spec.json> [--json]
// burst.json: { fixedFps?, frames: [{ png, frame, tMs }], events: [{ name, tMs, frame }] }; each
// `png` is a plain file name inside the burst file's own directory (nothing else is read).
// EXIT (verdict.mjs): 0 pass · 1 fail · 2 unverifiable.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { validateScenario } from "./lib/feature-scenario.mjs";
import { frameDelta } from "./motion-verdict.mjs";
import { pixelVerdict } from "./pixel-verdict.mjs";
import { decodePng } from "./png-codec.mjs";
import { EXIT, line, unverifiable, verdict } from "./verdict.mjs";

/** Box-filter downscale of an RGBA image to `width` (aspect kept). Never upscales. */
export function downscale(img, width) {
  if (!width || width >= img.width) return img;
  const height = Math.max(1, Math.round((img.height * width) / img.width));
  const data = Buffer.alloc(width * height * 4);
  const sx = img.width / width;
  const sy = img.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      const acc = [0, 0, 0, 0];
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const o = (yy * img.width + xx) * 4;
          for (let c = 0; c < 4; c++) acc[c] += img.data[o + c];
        }
      const n = (y1 - y0) * (x1 - x0);
      const d = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) data[d + c] = Math.round(acc[c] / n);
    }
  }
  return { width, height, data };
}

/** Pixel rects of fractional masks on a w x h frame. */
export function maskRects(masks = [], w, h) {
  return masks.map(({ rect: [x, y, mw, mh] }) => ({
    x0: Math.floor(x * w),
    y0: Math.floor(y * h),
    x1: Math.ceil((x + mw) * w),
    y1: Math.ceil((y + mh) * h),
  }));
}

/** { diffFraction, meanDelta, counted } for two same-size frames, masked pixels excluded. */
export function compareFrames(a, b, { frameDelta: tol, masks = [] }) {
  const rects = maskRects(masks, a.width, a.height);
  const inMask = (x, y) => rects.some((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1);
  const bm = { width: b.width, height: b.height, data: Buffer.from(b.data) };
  let over = 0;
  let counted = 0;
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++) {
      const o = (y * a.width + x) * 4;
      if (inMask(x, y)) {
        a.data.copy(bm.data, o, o, o + 4); // a masked pixel contributes nothing to meanDelta either
        continue;
      }
      counted++;
      const d =
        (Math.abs(a.data[o] - b.data[o]) +
          Math.abs(a.data[o + 1] - b.data[o + 1]) +
          Math.abs(a.data[o + 2] - b.data[o + 2])) /
        3;
      if (d > tol) over++;
    }
  return { diffFraction: counted ? over / counted : 0, meanDelta: frameDelta(a, bm), counted };
}

const timeOf = (item, fps) => (fps && item.frame != null ? (item.frame * 1000) / fps : item.tMs);
const firstOf = (events, name) => events.find((e) => e.name === name) ?? null;

function blankReason(burst, side) {
  if (!burst?.frames?.length) return `the ${side} burst has no frames`;
  if (burst.frames.every((f) => !pixelVerdict(f.image.data).ok))
    return `every ${side} frame is blank or uniform — nothing rendered to compare`;
  return null;
}

/**
 * candidate / reference: { fixedFps?, frames: [{ image: {width,height,data}, frame, tMs }], events }.
 * spec: a feature-scenario/1 object. Returns { verdict, status, offsetMs, events, frames, worst, reasons }.
 */
export function sequenceVerdict(candidate, reference, spec) {
  const out = (v, extra = {}) => ({ verdict: v, status: v.status, reasons: [], ...extra });
  const bad = validateScenario(spec).errors;
  if (bad.length) return out(unverifiable(`the scenario spec is invalid: ${bad.join("; ")}`));
  const blank = blankReason(reference, "reference") ?? blankReason(candidate, "candidate");
  if (blank) return out(unverifiable(blank, { unit: "frame(s)" }));
  const { frameDelta: fd, maxDiffFraction, eventMs } = spec.tolerances;
  const rFps = reference.fixedFps ?? spec.fixedFps;
  const cFps = candidate.fixedFps ?? spec.fixedFps;
  const reasons = [];
  const missingRef = spec.events.filter((n) => !firstOf(reference.events ?? [], n));
  if (missingRef.length)
    return out(
      unverifiable(
        `the reference lacks expected event(s) ${missingRef.join(", ")} — re-propose the reference`,
      ),
    );
  const cEvents = candidate.events ?? [];
  const missing = spec.events.filter((n) => !firstOf(cEvents, n));
  if (missing.length) reasons.push(`missing event(s): ${missing.join(", ")}`);
  const seen = cEvents
    .map((e) => e.name)
    .filter((n, i, a) => spec.events.includes(n) && a.indexOf(n) === i);
  const order = spec.events.filter((n) => seen.includes(n));
  if (seen.join() !== order.join())
    reasons.push(`event order ${seen.join(" > ")} != expected ${order.join(" > ")}`);
  const anchor = spec.events.find((n) => firstOf(cEvents, n));
  const offsetMs = anchor
    ? timeOf(firstOf(cEvents, anchor), cFps) - timeOf(firstOf(reference.events, anchor), rFps)
    : 0;
  const events = spec.events.map((name) => {
    const r = timeOf(firstOf(reference.events, name), rFps);
    const c = firstOf(cEvents, name);
    const cMs = c ? timeOf(c, cFps) - offsetMs : null;
    return { name, refMs: r, candMs: cMs, deltaMs: c ? cMs - r : null };
  });
  for (const e of events)
    if (e.deltaMs != null && Math.abs(e.deltaMs) > eventMs)
      reasons.push(
        `event ${e.name} is ${e.deltaMs > 0 ? "late" : "early"} by ${Math.abs(e.deltaMs).toFixed(0)} ms (tolerance ${eventMs})`,
      );

  const cTimes = candidate.frames.map((f) => timeOf(f, cFps));
  const gaps = cTimes
    .slice(1)
    .map((t, i) => Math.abs(t - cTimes[i]))
    .sort((a, b) => a - b);
  const slack = (gaps.length ? gaps[Math.floor(gaps.length / 2)] / 2 : 0) + 1;
  const frames = [];
  for (const [ri, rf] of reference.frames.entries()) {
    const target = timeOf(rf, rFps) + offsetMs;
    let ci = 0;
    for (let i = 1; i < cTimes.length; i++)
      if (Math.abs(cTimes[i] - target) < Math.abs(cTimes[ci] - target)) ci = i;
    if (Math.abs(cTimes[ci] - target) > slack) continue; // outside the candidate's window: uncovered
    const ref = rf.image;
    const cand = downscale(candidate.frames[ci].image, ref.width);
    if (cand.width !== ref.width || cand.height !== ref.height) {
      reasons.push(
        `frame size ${cand.width}x${cand.height} != reference ${ref.width}x${ref.height}`,
      );
      break;
    }
    const c = compareFrames(ref, cand, { frameDelta: fd, masks: spec.masks ?? [] });
    frames.push({ ref: ri, cand: ci, ...c, ok: c.diffFraction <= maxDiffFraction });
  }
  const failing = frames.filter((f) => !f.ok);
  for (const f of failing.slice(0, 3))
    reasons.push(
      `reference frame ${f.ref} vs candidate ${f.cand}: ${(f.diffFraction * 100).toFixed(1)}% of pixels differ (max ${(maxDiffFraction * 100).toFixed(1)}%)`,
    );
  const worst = [...frames].sort((a, b) => b.diffFraction - a.diffFraction).slice(0, 3);
  const of = reference.frames.length;
  const extra = { offsetMs, events, frames, worst, reasons };
  if (reasons.length)
    return {
      ...out(
        verdict({
          status: "fail",
          checked: frames.length,
          of,
          unit: "frame(s)",
          reason: reasons[0],
        }),
      ),
      ...extra,
    };
  if (frames.length < Math.ceil(of / 2))
    return {
      ...out(
        unverifiable(
          `the candidate burst covers only ${frames.length} of ${of} reference frames after alignment`,
          { unit: "frame(s)", of },
        ),
      ),
      ...extra,
    };
  return {
    ...out(verdict({ status: "pass", checked: frames.length, of, unit: "frame(s)" })),
    ...extra,
  };
}

/** Read a burst.json and its PNGs; every png must be a plain name inside the file's directory. */
export function loadBurst(file, { read = readFileSync } = {}) {
  const dir = path.dirname(path.resolve(file));
  const j = JSON.parse(read(file, "utf8"));
  const frames = (Array.isArray(j.frames) ? j.frames : []).map((f) => {
    const name = String(f?.png ?? "");
    if (!/^[A-Za-z0-9._-]+\.png$/.test(name))
      throw new Error(
        `burst frame png ${JSON.stringify(name)} must be a plain file name beside ${path.basename(file)}`,
      );
    return {
      image: decodePng(read(path.join(dir, name))),
      frame: f.frame ?? null,
      tMs: f.tMs ?? null,
    };
  });
  return { fixedFps: j.fixedFps ?? null, frames, events: Array.isArray(j.events) ? j.events : [] };
}

if (isEntrypoint(import.meta.url)) {
  const a = process.argv.slice(2);
  const flag = (n) => (a.includes(`--${n}`) ? a[a.indexOf(`--${n}`) + 1] : undefined);
  let r;
  try {
    const [c, ref, s] = ["candidate", "reference", "scenario"].map((n) => {
      const v = flag(n);
      if (!v) throw new Error(`--${n} <file> is required`);
      return v;
    });
    r = sequenceVerdict(loadBurst(c), loadBurst(ref), JSON.parse(readFileSync(s, "utf8")));
  } catch (e) {
    r = { verdict: unverifiable(`cannot judge: ${e.message}`), reasons: [] };
  }
  if (a.includes("--json"))
    process.stdout.write(`${JSON.stringify({ ...r, frames: undefined })}\n`);
  else process.stdout.write(`${line("sequence-verdict", r.verdict)}\n`);
  process.exitCode = EXIT[r.verdict.status];
}
