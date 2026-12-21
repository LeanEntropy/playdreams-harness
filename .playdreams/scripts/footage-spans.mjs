#!/usr/bin/env node
// footage-spans — DETERMINISTIC CANDIDATE GENERATION for the reference-footage
// intake (plan v2 §9, I1). It normalises the clip to CFR, finds the generalized
// letterbox/pillarbox crop, reads ffmpeg's scene-cut scores and the motion-regime
// change points, and emits CANDIDATE spans. It never decides which span is
// "gameplay" — that is the judgment half of §9 and it belongs to the user, who
// selects the span set (selectSpans) after reviewing the contact sheets.
//
// ffmpeg is the ONE sanctioned external binary (jen-frames-ffmpeg.mjs owns its
// discovery + preflight and is reused unmodified). Every function that touches it
// is either a pure ARGV builder or a pure PARSER, so the tests assert command shape
// and parse captured fixture output without spawning anything. RAW VIDEO NEVER
// ENTERS AN AGENT CONTEXT: frames stay inside the process; callers get JSON.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { edgeBarBox, motionEnergy } from "./footage-pixels.mjs";
import { extractFrames, ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { FOOTAGE_ANALYSIS, REFERENCE_FRAMES_DIR } from "./paths.mjs";

// Analysis sampling rate. Low on purpose: span boundaries and motion regimes are
// second-scale events, and a low rate keeps the frame set small enough to hold in
// memory without writing an image an agent could read.
export const ANALYSIS_FPS = 5;
export const DEFAULTS = {
  sceneThreshold: 0.3, // ffmpeg `scene` score above which a cut is reported
  minSpanS: 1.5, // boundaries closer than this merge (the weaker one loses)
  ambiguousBelow: 0.45, // an opening boundary weaker than this marks the span ambiguous
  changeWindow: 3, // frames each side of a motion change-point test
  changeDelta: 6, // mean-motion-energy step that counts as a regime change
};

// ── ffmpeg argv builders (pure) ──────────────────────────────────────────────

// Read the container banner only. `-f null -` with no filters is the cheapest way
// to make ffmpeg print stream info and exit; the info lands on stderr.
export function mediaInfoArgs(video) {
  return ["-hide_banner", "-i", video, "-f", "null", "-"];
}

// Re-encode to constant frame rate. Variable-frame-rate phone/screen captures
// make every timestamp downstream a lie, so intake normalises FIRST and every
// later measurement is taken against the normalised file.
export function cfrNormalizeArgs({ video, out, fps }) {
  return ["-y", "-i", video, "-vf", `fps=${fps}`, "-fps_mode", "cfr", "-an", out];
}

// Scene-change scores, printed as metadata on stdout so the parser never has to
// disentangle them from ffmpeg's own stderr chatter.
export function sceneScoreArgs({ video, threshold = DEFAULTS.sceneThreshold }) {
  return [
    "-hide_banner",
    "-i",
    video,
    "-filter_complex",
    `select='gt(scene,${threshold})',metadata=print:file=-`,
    "-an",
    "-f",
    "null",
    "-",
  ];
}

// ── ffmpeg output parsers (pure) ─────────────────────────────────────────────

// Duration / frame rate / dimensions from the `-i` banner. Any field ffmpeg did
// not print comes back null — NEVER a plausible default, because a guessed frame
// rate silently rescales every timestamp in the intake report.
export function parseMediaInfo(text) {
  const s = String(text);
  const dur = s.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const fps = s.match(/,\s*([\d.]+)\s*fps\b/);
  const dim = s.match(/,\s*(\d{2,5})x(\d{2,5})[\s,]/);
  return {
    durationS: dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : null,
    fps: fps ? Number(fps[1]) : null,
    width: dim ? Number(dim[1]) : null,
    height: dim ? Number(dim[2]) : null,
  };
}

// `metadata=print` emits a `frame:N pts_time:T` line followed by
// `lavfi.scene_score=S`. Pair them; a score with no preceding frame line is
// dropped rather than attached to the wrong frame.
export function parseSceneCuts(text) {
  const out = [];
  let pending = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const head = raw.match(/frame:(\d+)\s+pts:\S+\s+pts_time:([\d.]+)/);
    if (head) {
      pending = { frame: Number(head[1]), atS: Number(head[2]) };
      continue;
    }
    const score = raw.match(/lavfi\.scene_score=([\d.]+)/);
    if (score && pending) {
      out.push({ ...pending, strength: Number(score[1]), kind: "scene-cut" });
      pending = null;
    }
  }
  return out.sort((a, b) => a.atS - b.atS);
}

// ── motion-regime change points (pure, over synthesized or decoded frames) ────

// Per-pair motion energy, timestamped at the SECOND frame of each pair.
export function motionSeries(frames, { fps = ANALYSIS_FPS, startS = 0 } = {}) {
  const out = [];
  for (let i = 1; i < frames.length; i++)
    out.push({ atS: startS + i / fps, energy: motionEnergy(frames[i - 1], frames[i]) });
  return out;
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

// A change point is where the windowed mean motion energy STEPS. `strength` is
// the normalised step size, so it is comparable with a scene-cut score and both
// can feed one boundary list.
export function motionChangePoints(series, opts = {}) {
  const { changeWindow: w, changeDelta } = { ...DEFAULTS, ...opts };
  const out = [];
  for (let i = w; i + w <= series.length; i++) {
    const before = mean(series.slice(i - w, i).map((p) => p.energy));
    const after = mean(series.slice(i, i + w).map((p) => p.energy));
    const step = Math.abs(after - before);
    if (step < changeDelta) continue;
    const strength = Math.min(1, step / (changeDelta * 4));
    out.push({ atS: series[i].atS, strength, kind: "motion-change" });
  }
  return out;
}

// ── candidate spans ──────────────────────────────────────────────────────────

// CANDIDATE IDS ARE CLIP-QUALIFIED. Ids restart at `span-01` for every clip, so on a multi-clip
// corpus `span-01`..`span-07` each name a DIFFERENT stretch of footage in a different analysis
// file, while every citation of them reads as exact. The citation is only unambiguous because the
// state happens to carry the analysis path beside it — and that is not what a citation is for.
//
// The registry layer (reference-spans.mjs) already solved this for NAMED spans with clip-qualified
// kebab ids; this is the same fix one layer earlier, where the ids are generated.
//
// `clipId` is OPTIONAL in the pure function and REQUIRED at the CLI. The split is deliberate: the
// pure function keeps its old output byte-for-byte so no already-written analysis file and no
// already-stamped intake token is invalidated, while the only path that PRODUCES a new analysis
// can no longer produce a colliding one.
export function qualifiedSpanId(clipId, i) {
  const n = `span-${String(i).padStart(2, "0")}`;
  return clipId ? `${clipId}-${n}` : n;
}

// Merge boundaries, cut the timeline, and mark every span the evidence does not
// firmly support. `ambiguous` is NOT a soft warning: an ambiguous span may not be
// used without the user's explicit selection (selectSpans refuses otherwise).
export function candidateSpans({
  durationS,
  boundaries = [],
  minSpanS,
  ambiguousBelow,
  clipId,
} = {}) {
  const min = minSpanS ?? DEFAULTS.minSpanS;
  const amb = ambiguousBelow ?? DEFAULTS.ambiguousBelow;
  if (!(durationS > 0)) return { spans: [], errors: ["durationS must be > 0 to cut spans"] };
  const kept = [];
  for (const b of [...boundaries].sort((a, z) => a.atS - z.atS)) {
    if (b.atS <= 0 || b.atS >= durationS) continue;
    const prev = kept[kept.length - 1];
    if (prev && b.atS - prev.atS < min) {
      if (b.strength > prev.strength) kept[kept.length - 1] = b; // stronger boundary wins
      continue;
    }
    kept.push(b);
  }
  const edges = [{ atS: 0, strength: 1, kind: "clip-start" }, ...kept];
  const spans = edges.map((edge, i) => {
    const endS = i + 1 < edges.length ? edges[i + 1].atS : durationS;
    return {
      id: qualifiedSpanId(clipId, i + 1),
      startS: Number(edge.atS.toFixed(3)),
      endS: Number(endS.toFixed(3)),
      openedBy: edge.kind,
      cutStrength: Number(edge.strength.toFixed(3)),
      ambiguous: edge.strength < amb,
    };
  });
  return { spans, errors: [] };
}

/**
 * CROSS-CLIP id collisions. `validateSpans` proves ids are unique WITHIN one analysis; nothing
 * proved they were unique ACROSS the corpus, and unqualified ids guarantee they are not.
 *
 * `analyses` is a list of `{ clipId?, video?, path?, spans[] }`. An id appearing under more than
 * one clip is a collision: every citation of it is ambiguous while reading as exact, and the reader
 * cannot tell which stretch of footage was meant without also knowing which file the citation came
 * from — precisely the thing a citation exists to make unnecessary.
 *
 * Returns the collisions, never a boolean, so the reason travels with the refusal.
 */
export function spanIdCollisions(analyses = []) {
  const owners = new Map();
  for (const a of analyses ?? []) {
    const key = a?.clipId ?? a?.video ?? a?.path ?? "(unidentified analysis)";
    for (const s of a?.spans ?? []) {
      if (!s?.id) continue;
      if (!owners.has(s.id)) owners.set(s.id, new Set());
      owners.get(s.id).add(key);
    }
  }
  const out = [];
  for (const [id, keys] of owners) if (keys.size > 1) out.push({ id, clips: [...keys].sort() });
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function spanCollisionProblems(analyses = []) {
  return spanIdCollisions(analyses).map(
    (c) =>
      `span id "${c.id}" names a different stretch of footage in ${c.clips.length} analyses (${c.clips.join(", ")}) — an id resolving to several windows is worse than no id, because every citation of it reads as exact. Re-cut with --clip-id so candidate ids are clip-qualified.`,
  );
}

// Schema-level validation: ids unique, spans monotonic, non-overlapping, inside
// the clip, non-empty. Returns every violation, not the first.
export function validateSpans(spans, { durationS } = {}) {
  const errors = [];
  const seen = new Set();
  let prevEnd = -Infinity;
  for (const [i, s] of (spans ?? []).entries()) {
    if (seen.has(s.id)) errors.push(`duplicate span id "${s.id}"`);
    seen.add(s.id);
    if (!(s.endS > s.startS))
      errors.push(`${s.id}: endS (${s.endS}) must be > startS (${s.startS})`);
    if (s.startS < prevEnd)
      errors.push(
        `${s.id}: overlaps the previous span (starts at ${s.startS}, previous ended ${prevEnd})`,
      );
    if (i > 0 && s.startS < spans[i - 1].startS)
      errors.push(`${s.id}: spans must be monotonic in startS`);
    if (durationS != null && s.endS > durationS + 1e-6)
      errors.push(`${s.id}: endS (${s.endS}) runs past the clip duration (${durationS})`);
    prevEnd = s.endS;
  }
  return { ok: errors.length === 0, errors };
}

// The USER-VALIDATION step. Nothing downstream may consume a span the user did
// not select; an unknown id is an error, not a silent no-op; and a selection that
// picks NOTHING is a refusal, not an empty success.
export function selectSpans(spans, selectedIds) {
  const byId = new Map((spans ?? []).map((s) => [s.id, s]));
  const errors = [];
  const selected = [];
  for (const id of selectedIds ?? []) {
    const s = byId.get(id);
    if (!s) {
      errors.push(`unknown span id "${id}" — the user can only validate spans this clip produced`);
      continue;
    }
    if (selected.some((x) => x.id === id)) continue;
    selected.push(s);
  }
  if (!errors.length && !selected.length)
    errors.push("no spans selected — footage intake refuses to proceed on an unvalidated span set");
  const dropped = (spans ?? []).filter((s) => !selected.some((x) => x.id === s.id));
  return { ok: errors.length === 0, selected, dropped, errors };
}

// ── I/O layer (injectable ffmpeg runner; nothing pure above touches it) ───────

// Analyse a clip end to end: banner -> scene cuts -> analysis frames -> crop box
// -> motion change points -> candidate spans. Returns COMPACT JSON only.
export function analyzeFootage({
  video,
  workDir,
  clipId,
  preflight = ffmpegPreflight(),
  runFfmpeg,
  decodeFrames,
  fps = ANALYSIS_FPS,
  opts = {},
} = {}) {
  if (!preflight.ok) return { ok: false, reason: preflight.reason, hint: preflight.hint };
  if (!existsSync(video)) return { ok: false, reason: `video not found: ${video}` };
  const run = runFfmpeg ?? ((args) => captureFfmpeg(preflight.bin, args));
  const info = parseMediaInfo(run(mediaInfoArgs(video)));
  if (!(info.durationS > 0))
    return {
      ok: false,
      reason: "ffmpeg reported no duration — the clip is unreadable or truncated",
    };
  const cuts = parseSceneCuts(
    run(sceneScoreArgs({ video, threshold: opts.sceneThreshold ?? DEFAULTS.sceneThreshold })),
  );
  const frames = decodeFrames ? decodeFrames({ video, fps, workDir, preflight }) : [];
  const crop = frames.length ? edgeBarBox(frames) : null;
  const changes = frames.length ? motionChangePoints(motionSeries(frames, { fps }), opts) : [];
  const { spans, errors } = candidateSpans({
    durationS: info.durationS,
    boundaries: [...cuts, ...changes],
    ...opts,
    clipId,
  });
  return {
    ok: errors.length === 0,
    video,
    clipId: clipId ?? null,
    source: info,
    crop,
    counts: { sceneCuts: cuts.length, motionChanges: changes.length, spans: spans.length },
    spans,
    errors,
    validated: false, // flips only when the user selects a span set
    analyzedAt: new Date().toISOString(),
  };
}

// ffmpeg writes its banner to stderr and `metadata=print:file=-` to stdout; both
// matter, so BOTH are always concatenated — regardless of exit code. The earlier
// version returned stdout alone on a zero exit, which silently dropped the banner
// (and with it the duration) on every ffmpeg build where `-f null -` succeeds;
// analyzeFootage then refused the clip as "unreadable". spawnSync with an ARGUMENT
// ARRAY (never a shell pipe) per the project rule — spaces survive, and no
// measurement can be truncated.
function captureFfmpeg(bin, args) {
  const r = spawnSync(bin, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
}

// CLI: node footage-spans.mjs --video <path> --clip-id <id> [--work <dir>] [--out <json>]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const video = flag("video");
  if (!video) {
    console.error("[X] --video <path> is required");
    process.exit(1);
  }
  // REQUIRED at the CLI, optional in the pure function: this is the only path that produces a NEW
  // analysis file, so it is the only place a colliding id can be created.
  const clipId = flag("clip-id");
  if (!clipId) {
    console.error(
      "[X] --clip-id <id> is required — candidate ids restart at span-01 per clip, so without it two analyses name different footage with the same id and every citation of it is ambiguous",
    );
    process.exit(1);
  }
  const workDir = flag("work") ?? REFERENCE_FRAMES_DIR;
  const { decodePng } = await import("./png-codec.mjs");
  const res = analyzeFootage({
    video,
    workDir,
    clipId,
    decodeFrames: ({ video: v, fps, preflight }) =>
      extractFrames({ video: v, fps, outDir: workDir, preflight }).map((p) =>
        decodePng(readFileSync(p)),
      ),
  });
  const out = flag("out") ?? FOOTAGE_ANALYSIS;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(res, null, 2) + "\n");
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
