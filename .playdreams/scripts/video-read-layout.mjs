// video-read-layout — the SECOND frame grid, run twice, at two scales (design D6a, D6b).
//
// `footage-reference-layout.mjs` does not read the sweep's frames. It CFR-normalizes the source into
// its own `<work>/cfr.mp4`, extracts its OWN analysis frames from that file, and cuts its screen
// stills from it. So `layout.json` describes a DIFFERENT sampling of one video from the one the
// measurements cite, and its `atS` values sit on a resampled timeline. Both grids are named on the
// record and neither converts into the other by arithmetic — that is D6a, and it is why this module
// writes `grids.layout` / `grids.layoutNative` rather than folding a box into a citation.
//
// AND THE SECOND RUN IS THE POINT. At the analyser's default `width: 240` a 1080-wide capture is
// analysed at 0.22 of capture scale; a four-item shelf fused with the score box and measured FIVE,
// while 23/16 rows of letterbox shifted every measured y by ~0.046 against a 0.043 tolerance.
// Together they plateaued a convergence loop for three iterations. THE PLATEAU WAS THE INSTRUMENT,
// NOT THE GAME. So every load-bearing count is measured at two scales, and the disagreement — never
// the finer reading — is the finding (D6b, graded in `video-read-layout-verdict.mjs`).
//
// THE NATIVE RUN GOES FIRST, and that ordering is load-bearing rather than incidental.
// `footage-reference-layout.mjs:329-333` writes its stills into `dirname(--out)/screens` and DELETES
// every `screen-*.png` already there. Both `--out` paths the design fixes — `<read>/layout.json` and
// `<read>/layout-native.json` — sit in the read root, so both runs share ONE `screens/` directory
// and the second run wipes the first's stills. Running native first means the surviving `screens/`
// belongs to the default-scale `layout.json`, which is the human-facing inventory its own
// `still.path` fields point at; the native run's stills are a byproduct nothing cites, and their
// supersession is recorded rather than left to be discovered.
//
// A LAYOUT FAILURE IS RECORDED, NOT THROWN. The sweep is the citation basis and its failure ends the
// run; a layout is component boxes, and a read whose measurements stand on no box is still a read.
// So a refusing analyser (or a native run over the cost cap) lands as a step status plus a reason,
// and the D6/D10a parts grade `unverifiable` off it — one scale is never a pass.
import { readFileSync } from "node:fs";

import { LAYOUT_DEFAULTS } from "./footage-reference-layout.mjs";
import { containedPath, rmContained } from "./video-read-primitives.mjs";

/** Native first (see the header), then the default scale that owns `screens/`. */
export const LAYOUT_STEPS = Object.freeze(["layoutNative", "layout"]);

export const LAYOUT_FILES = Object.freeze({
  layout: "layout.json",
  layoutNative: "layout-native.json",
});
const WORK = Object.freeze({ layout: "layout-work", layoutNative: "layout-work-native" });

/**
 * The cost ceiling on the native re-run, in decoded megapixels.
 *
 * The analyser has NO `--spans` flag: it analyses the whole clip, decodes every analysis frame in
 * JS, and writes them all to disk first. At capture width that is the difference between a 240-wide
 * frame and a 1080-wide one — ~20x the pixels and ~20x the scratch bytes — so an unbounded native
 * run on a long clip fills a disk before it produces a number.
 *
 * THE NUMBER IS ANCHORED, NOT PICKED: the clip that produced D6b's measured incident (162 s at
 * 1080x2340, 5 fps => 810 frames x 2.53 Mpx = 2048 Mpx) still runs under it. Over the cap the step
 * is SKIPPED with its arithmetic, every count is `unverifiable`, and the only honest remedy is a
 * shorter clip — narrowing `--spans` cannot help a script that has no such flag.
 */
export const NATIVE_MAX_MEGAPIXELS = 2500;

export function layoutArgv({ video, out, work, width, fps = LAYOUT_DEFAULTS.fps }) {
  // `--out` is pinned by the caller and is what puts `screens/` at `dirname(--out)/screens`; `--fps`
  // and `--width` are passed EXPLICITLY even when they equal the defaults, so the argv states the
  // instrument the recorded grid claims rather than inheriting it.
  return [
    "--video",
    video,
    "--out",
    out,
    "--work",
    work,
    "--fps",
    String(fps),
    "--width",
    String(width),
  ];
}

export function readLayout(readRoot, which = "layout") {
  try {
    return JSON.parse(readFileSync(containedPath(readRoot, LAYOUT_FILES[which]), "utf8"));
  } catch {
    return null;
  }
}

/** `screenId -> {screen, comps: componentId -> component}` for the D6a join and D10a's census. */
export function layoutIndex(doc) {
  const out = new Map();
  for (const sc of doc?.screens ?? [])
    out.set(sc.id, {
      screen: sc,
      comps: new Map((sc.components ?? []).map((c) => [c.id, c])),
    });
  return out;
}

/**
 * The `grids` block for one layout document (D6a's shape, D6b's step 1).
 *
 * `analysisScale` is `analysisSize.w / captureSize.w` — the SAME expression `layout-diff.mjs:252`
 * uses, whose field vocabulary transfers to one document even though its two-document predicate does
 * not. `requestedWidth` is recorded BESIDE it because they differ whenever a pillarbox is cropped
 * away, and it is `requestedWidth` — not the post-crop analysis width — that says whether the second
 * run was actually run at capture scale.
 *
 * `closeRx` and `activityFrac` are carried because a scale change is NOT the only way two boxes
 * fuse: `closeRx` closes horizontally "to fuse glyphs into a readout", and `activityFrac`'s own
 * comment records that 0.12 "bled a score's glow halo down into the shelf below it and fused the
 * two". The analyser's CLI exposes neither, so they are recorded from `LAYOUT_DEFAULTS` and are the
 * values every run of this composer used.
 */
export function layoutGrid(doc, { role, requestedWidth }) {
  const a = doc?.analysis ?? {};
  const cap = doc?.captureSize ?? { w: null, h: null };
  const bars = a.crop?.bars ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const size = a.analysisSize ?? null;
  return {
    role,
    requestedWidth,
    cfrFps: LAYOUT_DEFAULTS.cfrFps,
    analysisFps: a.fps ?? null,
    analysisFrames: a.frames ?? null,
    analysisSize: size,
    captureSize: cap,
    analysisScale: size?.w && cap.w ? Number((size.w / cap.w).toFixed(4)) : null,
    crop: {
      bars,
      barPixels: (bars.top ?? 0) + (bars.bottom ?? 0) + (bars.left ?? 0) + (bars.right ?? 0),
      space:
        "ANALYSIS pixels of the uncropped analysis frame, not capture pixels — every normalized coordinate in this document is normalized against the CROPPED frame",
    },
    closeRx: LAYOUT_DEFAULTS.closeRx,
    activityFrac: LAYOUT_DEFAULTS.activityFrac,
    counts: {
      screens: doc?.counts?.screens ?? null,
      components: (doc?.screens ?? []).reduce((n, sc) => n + (sc.components?.length ?? 0), 0),
    },
    timebase:
      "CFR-resampled at cfrFps; NOT convertible to a sweep frame number by any arithmetic (D6a rule 3)",
  };
}

/** `{ok:true, doc}` or `{ok:false, reason}` — the analyser writes its `--out` file even when it
 *  refuses and exits 1, so the file it wrote carries the reason worth reporting. */
function analyse(spawn, { readRoot, rec, run, step, width }) {
  // NEVER RESUME INTO A DIRTY WORK DIR. The analyser caches BY FILE EXISTENCE — it reuses
  // `<work>/cfr.mp4` if the file exists and `<work>/analysis` if it holds any frame — so an
  // interrupted run looks complete to the next one and a truncated `cfr.mp4` is analysed as the
  // whole clip. Resume is by completed STEP, and the step clears its own scratch first.
  rmContained(readRoot, [WORK[step]]);
  const out = containedPath(readRoot, LAYOUT_FILES[step]);
  const work = containedPath(readRoot, WORK[step]);
  try {
    spawn("layout", layoutArgv({ video: rec.source.path, out, work, width }), run);
  } catch (err) {
    const wrote = readLayout(readRoot, step);
    return { ok: false, reason: wrote?.reason ?? String(err?.message ?? err).split("\n")[0] };
  }
  const doc = readLayout(readRoot, step);
  if (!doc?.ok)
    return {
      ok: false,
      reason: doc?.reason ?? `${LAYOUT_FILES[step]} was not written or did not parse`,
    };
  return { ok: true, doc };
}

const skipped = (rec, step, reason) => {
  rec.grids[step] = null;
  return { line: `SKIPPED — ${reason}`, status: "skipped", reason };
};

function defaultLayoutStep(spawn) {
  return (readRoot, rec, run) => {
    const r = analyse(spawn, {
      readRoot,
      rec,
      run,
      step: "layout",
      width: LAYOUT_DEFAULTS.width,
    });
    if (!r.ok) return skipped(rec, "layout", `the analyser refused: ${r.reason}`);
    rec.grids.layout = layoutGrid(r.doc, {
      role: "component boxes only",
      requestedWidth: LAYOUT_DEFAULTS.width,
    });
    const g = rec.grids.layout;
    return `${g.counts.screens} screen(s), ${g.counts.components} component(s) at ${g.analysisScale} of capture scale${g.crop.barPixels ? `, ${g.crop.barPixels} bar pixel(s) cropped` : ""}`;
  };
}

/**
 * The native-scale re-run (D6b step 3). Its width comes from the PROBE rather than from the default
 * run's own `captureSize`, because it runs first — and that makes the two an independent pair:
 * `comparabilityPart` refuses a native run whose requested width is not the capture width the
 * analyser itself measured, so ffprobe and ffmpeg disagreeing about the source dimensions is a
 * finding rather than a silently mis-scaled second channel.
 */
function nativeLayoutStep(spawn) {
  return (readRoot, rec, run, ctx) => {
    const w = ctx?.probe?.width;
    const h = ctx?.probe?.height;
    if (!(w > 0) || !(h > 0))
      return skipped(
        rec,
        "layoutNative",
        "ffprobe reported no source dimensions, so there is no capture scale to re-run at — a second scale nobody could name is not a second channel",
      );
    const frames = Math.ceil((ctx.durationS ?? 0) * LAYOUT_DEFAULTS.fps);
    const mpx = Math.round((frames * w * h) / 1e6);
    if (mpx > NATIVE_MAX_MEGAPIXELS)
      return skipped(
        rec,
        "layoutNative",
        `the native re-run projects ${frames} analysis frame(s) x ${w}x${h} = ${mpx} megapixels, over the ${NATIVE_MAX_MEGAPIXELS} Mpx cap. Remedy: a SHORTER clip — footage-reference-layout.mjs has no --spans flag and always analyses the whole video, so narrowing the read's spans cannot narrow this. Every load-bearing count stays unverifiable until a second scale exists.`,
      );
    const r = analyse(spawn, { readRoot, rec, run, step: "layoutNative", width: w });
    if (!r.ok) return skipped(rec, "layoutNative", `the analyser refused: ${r.reason}`);
    rec.grids.layoutNative = {
      ...layoutGrid(r.doc, { role: "comparability re-run — counts only", requestedWidth: w }),
      // Its stills are written into the SAME `screens/` the default run then clears and rewrites
      // (`footage-reference-layout.mjs:329-333`). Nothing cites them; the supersession is recorded so
      // a dangling `still.path` in this document reads as expected rather than as damage.
      stillsSuperseded: true,
    };
    const g = rec.grids.layoutNative;
    return `${g.counts.screens} screen(s), ${g.counts.components} component(s) re-measured at capture width ${w} (${mpx} Mpx decoded)`;
  };
}

/** Bound to the caller's `spawnScript` so this module never imports the step layer back. */
export function makeLayoutRunners(spawn) {
  return { layout: defaultLayoutStep(spawn), layoutNative: nativeLayoutStep(spawn) };
}
