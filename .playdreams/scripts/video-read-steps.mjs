// video-read-steps — the three shipped footage scripts, run as CHILD PROCESSES over one read, in
// the ONE order that makes the refusal mean anything (design D2a, D2c, D7).
//
//   1. footage-sweep.mjs  --registry <read>/extractions.json   the citation basis: frames + manifest
//   2. footage-spans.mjs  --out <read>/analysis.json           candidate cuts and candidate spans
//   3. footage-camera.mjs classify --out <read>/camera.json    the per-span camera regime
//   4. spanSetDecision(...)                                    consulted, recorded, never authorizing
//
// THE ORDER IS THE POINT. The classification runs and is consulted BEFORE any measurement stands on
// a span: "a classification produced after the measurements it should have gated is worse than
// none: it looks like a check and acts on nothing."
//
// AND THE CONSULT IS NOT AN INTAKE. `footage-refusals.mjs:9-15` — "these are NOT the boundary;
// import them only to ASK, never to authorize." So `spanSetDecision` is asked, its answer is
// recorded, and it produces a `coverage` GAP ROW, not a token. `footage-intake.mjs` is never run:
// its state file is `REFERENCE_DIR/intake-state.json`, outside the read, and running it would fold
// this read into a reference game's stage machine.
//
// CONTAINMENT IS MEASURED, NOT ASSERTED (D2). Every path handed to a child goes through
// `containedPath` FIRST, because three of these scripts write or DELETE paths DERIVED from a flag:
// `footage-camera.mjs classify` recursively deletes `<--work>/<span-id>` (`:516`, `:552`), and
// `footage-spans.mjs --work` defaults to the reference frames tree when omitted.
//
// NOTHING IS STAGED-THEN-RENAMED FOR THE SWEEP, and that is deliberate rather than an omission of
// §6's atomic-publish rule: `footage-sweep.mjs` bakes `outDir: resolve(outDir)` into the manifest
// (`:363`) AND registers that manifest (`:481`), so a sweep written into `.staging/` and renamed
// afterwards publishes a manifest whose recorded root does not exist and whose frames `resolveFrame`
// then cannot find. The sweep is already crash-safe on its own terms — `clearOwnFrames` clears only
// this extraction's files before a re-run, and the registry write is locked and atomic. The two
// JSON-producing steps ARE staged, because for them the rename is free and correct.
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  deriveFfprobeBin,
  parseProbeJson,
  probeArgs,
  resolveFps,
  resolveSpans,
} from "./footage-sweep.mjs";
import { ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { sweepStatus } from "./reference-corpus.mjs";
import { EXIT } from "./verdict.mjs";
import { LAYOUT_STEPS, makeLayoutRunners } from "./video-read-layout.mjs";
import { cleanWork, containedPath, refuse, rmContained } from "./video-read-primitives.mjs";
import { capProblems, capsUnchecked, projectedFrames } from "./video-read-record.mjs";
import { consultSpanSet } from "./video-read-steps-verdict.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = Object.freeze({
  sweep: path.join(here, "footage-sweep.mjs"),
  spans: path.join(here, "footage-spans.mjs"),
  camera: path.join(here, "footage-camera.mjs"),
  layout: path.join(here, "footage-reference-layout.mjs"),
});

// The two layout runs (S4) come AFTER the camera consult's inputs are produced and are ordered
// native-first among themselves — `video-read-layout.mjs` states why the order is load-bearing.
export const STEPS = Object.freeze(["sweep", "spans", "camera", ...LAYOUT_STEPS]);

// An ARGUMENT ARRAY, never a shell string and never `{shell:true}`: spaces, `&`, quotes and
// non-ASCII characters in a video path never reach a shell on any of the three platforms.
function defaultRun(bin, args) {
  return execFileSync(bin, args, {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Run one shipped script. Its stdout is DISCARDED — every one of the three prints its whole result
 *  document, and the read reads the file it wrote. Raw footage never enters an agent context. */
function spawnScript(name, args, run) {
  try {
    run(process.execPath, [SCRIPTS[name], ...args]);
  } catch (err) {
    const tail = String(err?.stderr || err?.message || "")
      .trim()
      .split("\n")
      .slice(-8)
      .join("\n");
    refuse(`${path.basename(SCRIPTS[name])} exited ${err?.status ?? "?"}: ${tail}`);
  }
}

/** ffprobe, through the same discovery `footage-sweep.mjs` uses. No ffmpeg: the preflight's own
 *  per-OS hint is reported verbatim and the run stops. It does not fall back to anything. */
export function probeSource(video, { run = defaultRun, preflight = ffmpegPreflight() } = {}) {
  if (!preflight.ok) refuse(`${preflight.reason}. ${preflight.hint}`);
  return parseProbeJson(run(deriveFfprobeBin(preflight.bin), probeArgs(video)));
}

/**
 * The declared basis, RESOLVED against the probe — `native` becomes the measured `avg_frame_rate`
 * and `whole` becomes the clip's one span. Neither is invented here: both were TYPED by the
 * operator as an explicit choice (D7), and this only asks the file what they mean.
 */
export function resolveBasis(basis, probe) {
  const fps = basis.fps === "native" ? resolveFps("native", probe).fps : basis.fps;
  const spans = basis.whole ? resolveSpans(null, probe.durationS) : basis.spans;
  return { fps, spans };
}

/**
 * The two caps S2 could not check, enforced now that a probe exists and BEFORE ffmpeg runs (D7).
 * A cap that could not be computed is refused rather than passed: an unmeasured limit is not a
 * limit. The only remedy a breach names is NARROW `--spans` — never "lower the fps", because that
 * is not a way to fit under a disk budget, it is a change to what the read is capable of finding.
 */
export function enforceCaps(rec, probe) {
  const durationS = probe?.durationS ?? null;
  // Checked BEFORE the basis is resolved, because `--spans whole` cannot even be expressed without
  // it — and because "the cap was not measured" must arrive as this tool's own refusal rather than
  // as `resolveSpans`'s incidental throw two lines later.
  if (durationS === null)
    refuse(
      "ffprobe reported no duration for this clip, so the source-duration cap cannot be measured and the whole-clip span cannot be resolved — an unmeasured cap is never a pass",
    );
  const { fps, spans } = resolveBasis(rec.basis, probe);
  const unchecked = capsUnchecked({ durationS, spans, fps });
  if (unchecked.length)
    refuse(
      `ffprobe did not settle ${unchecked.length} cap(s): ${unchecked.join("; ")} — an unmeasured cap is never a pass, so nothing is extracted`,
    );
  const over = capProblems({ bytes: rec.source?.bytes ?? null, durationS, spans, fps }, rec.caps);
  if (over.length) refuse(over.join(" | "));
  rec.caps = { ...rec.caps, durationS, projectedFrames: projectedFrames(spans, fps) };
  return { fps, spans, durationS };
}

// ── the three steps ──────────────────────────────────────────────────────────

/** `--spans` is omitted for a `whole` read: `resolveSpans(null, durationS)` is what the sweep does
 *  with no flag, so the whole-clip path and the spanned path stay ONE code path downstream. */
export function sweepArgv({ readRoot, rec }) {
  const b = rec.basis;
  return [
    "--video",
    rec.source.path,
    "--clip-id",
    rec.clipId,
    "--fps",
    String(b.fps),
    "--width",
    String(b.width),
    ...(b.whole ? [] : ["--spans", b.raw]),
    "--out-dir",
    containedPath(readRoot, "frames"),
    // NEVER the default registry: `migrateReferenceClips` folds EXTRACTIONS_REGISTRY into the gate
    // ledger's clip corpus, so a read sharing it silently becomes part of that game's evidence.
    "--registry",
    containedPath(readRoot, "extractions.json"),
  ];
}

export function spansArgv({ readRoot, rec, out }) {
  return [
    "--video",
    rec.source.path,
    "--clip-id",
    rec.clipId,
    "--work",
    containedPath(readRoot, "spans-work"),
    "--out",
    out,
  ];
}

export function cameraArgv({ readRoot, rec, analysis, out }) {
  return [
    "classify",
    "--analysis",
    analysis,
    "--video",
    rec.source.path,
    "--out",
    out,
    // No `--width` / `--fps`: the classifier's own reference width is the only setting its (already
    // unbenchmarked) thresholds were stated at, and it says a lower width is a PROXY that hardens
    // them toward `unknown`. No `--spans` either — the regime list must cover EVERY candidate span,
    // or `spanSetDecision` reads a narrower clip than the one being measured.
    "--work",
    containedPath(readRoot, "camera-work"),
  ];
}

function sweepStep(readRoot, rec, run) {
  spawnScript("sweep", sweepArgv({ readRoot, rec }), run);
  const manifestPath = path.join(containedPath(readRoot, "frames"), "extraction-manifest.json");
  if (!existsSync(manifestPath))
    refuse(`footage-sweep.mjs exited 0 and wrote no manifest at ${manifestPath}`);
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  // The SWEEP grid, named on the record so a layout box can never be mistaken for a citation (D6a).
  rec.grids.sweep = {
    role: "citation basis",
    extraction: m.extraction,
    fpsExtraction: m.fpsExtraction,
    fpsNominal: m.fpsNominal,
    fpsAverage: m.fpsAverage,
    width: m.width,
    height: m.height,
    frameCount: m.frameCount,
    sourceSha256: m.sourceSha256,
    sweepState: sweepStatus(m).state,
    timebase: "source presentation timestamps (extraction-manifest.json frames[].tS)",
  };
  return `${m.frameCount} frame(s) @ ${m.fpsExtraction}fps — ${m.extraction}`;
}

/** A step's work directory is cleared BEFORE the child runs, every time. `extractFrames` (the path
 *  `footage-spans.mjs --work` takes) does NOT clear its output directory and then LISTS every PNG
 *  in it, so a dirty work dir feeds one run's stale frames into the next run's motion series — the
 *  same shape as the layout analyser's cache-by-existence trap §6 names, in a script §6 does not. */
function staged(readRoot, step, name, work) {
  rmContained(readRoot, [work, path.join(".staging", step)]);
  const dir = containedPath(readRoot, path.join(".staging", step));
  mkdirSync(dir, { recursive: true });
  return { tmp: path.join(dir, name), final: containedPath(readRoot, name) };
}

function spansStep(readRoot, rec, run) {
  const { tmp, final } = staged(readRoot, "spans", "analysis.json", "spans-work");
  spawnScript("spans", spansArgv({ readRoot, rec, out: tmp }), run);
  renameSync(tmp, final);
  const doc = JSON.parse(readFileSync(final, "utf8"));
  return `${doc.spans?.length ?? 0} candidate span(s), ${doc.counts?.sceneCuts ?? 0} scene cut(s)`;
}

function cameraStep(readRoot, rec, run) {
  const { tmp, final } = staged(readRoot, "camera", "camera.json", "camera-work");
  const analysis = containedPath(readRoot, "analysis.json");
  if (!existsSync(analysis))
    refuse(`no ${analysis} — the camera classification is computed FROM the candidate spans`);
  spawnScript("camera", cameraArgv({ readRoot, rec, analysis, out: tmp }), run);
  renameSync(tmp, final);
  const doc = JSON.parse(readFileSync(final, "utf8"));
  const regimes = [...new Set(Object.values(doc).map((c) => c?.regime ?? "unknown"))];
  return `${Object.keys(doc).length} span(s) classified: ${regimes.join(", ")} (EXPERIMENTAL, unbenchmarked)`;
}

// A runner returns a line (it completed) or `{line, status, reason}` — the layout runs use the
// second form, because a refusing analyser or a native re-run over its cost cap is RECORDED and the
// read continues, where a failing sweep ends it: the sweep is the citation basis, a layout is boxes.
const RUNNERS = {
  sweep: sweepStep,
  spans: spansStep,
  camera: cameraStep,
  ...makeLayoutRunners(spawnScript),
};

/**
 * Run every step this read still owes, then consult the refusal.
 *
 * RESUME IS BY COMPLETED STEP, never by file existence — `footage-reference-layout.mjs` caches by
 * existence and an interrupted run therefore looks complete to the next one, with a truncated
 * `cfr.mp4` analysed as the whole clip. `--force` re-runs everything.
 *
 * The span-set consult is PURE and always runs: `--select` after a completed sweep needs no ffmpeg.
 */
export function runSteps(readRoot, rec, opts = {}) {
  const { selectedIds = null, force = false, run = defaultRun, probe = probeSource } = opts;
  const printed = [];
  const todo = STEPS.filter((s) => force || rec.steps?.[s]?.status !== "complete");
  // The probe travels WITH the steps: the native-scale layout re-run is spawned before any layout
  // document exists, so the capture width it must run at can only come from the source itself.
  let ctx = null;
  if (todo.length) {
    if (!existsSync(rec.source?.path ?? ""))
      refuse(`the source video is no longer at ${rec.source?.path} — nothing can be extracted`);
    const p = probe(rec.source.path, { run });
    ctx = { probe: p, ...enforceCaps(rec, p) };
    printed.push(
      `basis resolved: ${ctx.fps}fps over ${ctx.spans.length} span(s), ${rec.caps.projectedFrames} projected frame(s)`,
    );
  }
  for (const step of STEPS) {
    if (!todo.includes(step)) {
      printed.push(`${step}: already complete — skipped (--force re-runs it)`);
      continue;
    }
    const done = RUNNERS[step](readRoot, rec, run, ctx);
    const out = typeof done === "string" ? { line: done, status: "complete" } : done;
    printed.push(`${step}: ${out.line}`);
    rec.steps = {
      ...rec.steps,
      [step]: {
        status: out.status,
        completedAtUtc: new Date().toISOString(),
        ...(out.reason ? { reason: out.reason } : {}),
      },
    };
  }
  printed.push(...consultSpanSet(readRoot, rec, { selectedIds }));
  // The same sweep `init` makes: the work dirs and `.staging/` are regenerable scratch, and nothing
  // resumes from them — resume is by completed STEP, so removing them cannot cost a re-run anything.
  cleanWork(readRoot);
  return { code: EXIT.pass, printed };
}
