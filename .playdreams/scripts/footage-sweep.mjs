#!/usr/bin/env node
// footage-sweep — THE PRODUCER for the `extraction` field. Fixes gap-log G2/G24:
// `reference-measurement-anchoring` mandates a four-part citation `(clip, frame,
// extraction, fps)` and nothing on the intake path ever wrote the third part. The
// absence list had to RECONSTRUCT an extraction basis by inference (283 frames /
// 56.533s = 5.006 fps, corroborated against span boundaries via PNG byte-size
// discontinuities) because no manifest existed. This is that manifest's producer.
//
// WHY A STAMPED NAME MATTERS: two different frame sets of clip-01 already share
// the bare id `f_0069` in this project (a persisted 5.006fps set, a dense pass's
// span04 numbering, a vision pass's ~2fps set) and point at three different
// images. This script makes that impossible by construction: every frame file
// carries its clip id AND extraction slug in its own name, so a bare `f_####`
// can never be written, and the manifest records the presentation timestamp for
// every frame it wrote — the load-bearing part, since it is what lets a citation
// resolve to a real moment in the source video rather than a name someone typed.
//
// VFR HONESTY (gap-log G1). ffprobe's r_frame_rate is the CONTAINER'S NOMINAL
// rate (30/1 on this project's clips) and avg_frame_rate is the TRUE measured
// rate (~29.63 / ~29.66) computed from the actual frame count and duration. They
// are recorded SEPARATELY in every manifest — collapsing them would silently
// reintroduce the ~1.2% systematic error G1 exists to name. "native" fps means
// avg_frame_rate, never r_frame_rate.
//
// CLI:
//   node footage-sweep.mjs --video <path> --clip-id clip-01 [--fps 30|native]
//                          [--width native|360] [--spans 0:12.4,30:41.2]
//                          --out-dir <dir>
//   node footage-sweep.mjs --verify <extraction-name>
//   node footage-sweep.mjs --list
//   node footage-sweep.mjs --help
//
// RAW VIDEO NEVER REACHES AN AGENT CONTEXT: ffmpeg writes frame FILES; this
// process reads only file names, byte hashes and ffprobe/ffmpeg text output.
//
// ── WHY NOTHING AUTOMATED INVOKES THE PRODUCER, AND WHY THAT IS A DECISION ────
// (Recorded here the way footage-quality.mjs records incident G27, so the
// disconnection reads as a choice rather than an oversight and nobody "fixes" it
// later by wiring a route row to the extraction itself.)
//
// The EXTRACTION half of this file is HAND-RUN, permanently. It is expensive
// (ffmpeg over full-length clips) and, more decisively, its parameters are
// per-clip HUMAN JUDGEMENT: which spans matter, what sampling rate resolves the
// mechanic being studied, whether native VFR or a forced rate is the honest
// basis. A caller that picked those automatically would be inventing the very
// measurement basis the four-part citation exists to make traceable — the same
// shape as G27, where a threshold that answered one question was promoted into a
// gate answering another. An automated sweep would produce a manifest nobody
// chose, and every citation resting on it would inherit that choice silently.
//
// WHAT IS AUTOMATED IS THE ABSENCE. Not running the producer used to be
// invisible: a route could complete with zero extractions ever taken and nothing
// said so. `--verify-cited` closes that without touching the producer — it reads
// which extractions the route's own measurement ledger CITES and verifies each,
// and when the ledger cites NONE it exits `unverifiable`, never 0. The route
// renders that as UNVERIFIED, exactly as it renders the corpus row's unasked
// question. The producer stays hand-run; its absence stops being silent.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ffmpegPreflight } from "./jen-frames-ffmpeg.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { EXTRACTIONS_REGISTRY } from "./paths.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const round3 = (v) => Number(v.toFixed(3));

// ── ffprobe: pure argv builder + pure parser, never spawned in a test ───────

export function probeArgs(video) {
  return [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=r_frame_rate,avg_frame_rate,width,height,nb_frames:format=duration",
    "-of",
    "json",
    video,
  ];
}

// "25125/848" -> 29.628...; a bare "N/A" or 0-denominator fraction is NEVER a
// plausible default, it is null — same discipline as parseMediaInfo in
// footage-spans.mjs.
export function parseFraction(s) {
  if (s == null) return null;
  const m = /^(\d+)\/(\d+)$/.exec(String(s).trim());
  if (!m) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  const den = Number(m[2]);
  return den ? Number(m[1]) / den : null;
}

export function parseProbeJson(text) {
  const j = JSON.parse(text);
  const s = j.streams?.[0] ?? {};
  return {
    rFrameRate: parseFraction(s.r_frame_rate),
    avgFrameRate: parseFraction(s.avg_frame_rate),
    width: s.width != null ? Number(s.width) : null,
    height: s.height != null ? Number(s.height) : null,
    nbFrames: s.nb_frames != null && s.nb_frames !== "N/A" ? Number(s.nb_frames) : null,
    durationS: j.format?.duration != null ? Number(j.format.duration) : null,
  };
}

// ── naming: the whole fix in three pure functions ────────────────────────────

// STABLE and DETERMINISTIC by construction: every input that could change the
// pixels or the frame grid (clip, output width, extraction fps, output size) is
// in the string, formatted with a fixed precision. Same inputs -> same name,
// always; different inputs -> a different name, always. Nothing here is a
// counter or a timestamp, which is what would make two identical sweeps collide
// under different names or two different sweeps collide under the same one.
export function extractionName({ clipId, widthLabel, fps, width, height }) {
  return `${clipId}@${widthLabel}/${fps.toFixed(3)}fps/${width}x${height}`;
}

// A filename-safe SHORT form of the same identity, baked into every frame file
// alongside the clip id — this is what makes a bare `f_0069` impossible to
// write (gap-log G24). Not required to be as precise as extractionName (that
// lives in the manifest); it only has to disambiguate what a human sees on disk.
function fpsSlug(fps) {
  const r1 = Math.round(fps * 10) / 10;
  return Number.isInteger(r1) ? String(r1) : String(r1).replace(".", "p");
}
export function extractionSlug({ widthLabel, fps }) {
  return `${widthLabel}${fpsSlug(fps)}`;
}

const framePrefix = ({ clipId, slug }) => `${clipId}__${slug}__f_`;
export function framePattern({ clipId, slug }) {
  return `${framePrefix({ clipId, slug })}%05d.png`;
}
export function frameFileName({ clipId, slug, frame }) {
  return `${framePrefix({ clipId, slug })}${String(frame).padStart(5, "0")}.png`;
}

// ── fps / width / span resolution (pure, given a probe result) ──────────────

export function resolveFps(fpsArg, probe) {
  if (fpsArg == null || fpsArg === "native") {
    if (!(probe.avgFrameRate > 0))
      throw new Error(
        "ffprobe reported no avg_frame_rate for this clip — pass --fps explicitly, never assume nominal",
      );
    return { fps: round3(probe.avgFrameRate), source: "avg_frame_rate (native, measured)" };
  }
  const n = Number(fpsArg);
  if (!(n > 0)) throw new Error(`--fps must be a positive number or "native", got "${fpsArg}"`);
  return { fps: round3(n), source: "explicit --fps" };
}

// ffmpeg's scale=W:-2 rounds the derived height to the nearest EVEN value so the
// yuv420 encoder never chokes on an odd dimension; this mirrors that arithmetic
// so the manifest's recorded height matches what actually landed on disk.
export function resolveWidth(widthArg, srcWidth, srcHeight) {
  if (widthArg == null || widthArg === "native")
    return { label: "native", width: srcWidth, height: srcHeight, scaled: false };
  const w = Number(widthArg);
  if (!(w > 0)) throw new Error(`--width must be a positive number or "native", got "${widthArg}"`);
  let h = Math.round((w * srcHeight) / srcWidth);
  if (h % 2 !== 0) h -= 1;
  return { label: `w${w}`, width: w, height: Math.max(2, h), scaled: true };
}

// "0:12.4,30:41.2" -> [{startS,endS}, ...]. No --spans at all means the WHOLE
// clip, expressed as one span, so the sweep and the spanned-window code paths
// share the exact same downstream logic rather than forking on "is this global".
export function resolveSpans(spansArg, durationS) {
  if (!spansArg) {
    if (!(durationS > 0)) throw new Error("no --spans given and the clip's duration is unknown");
    return [{ startS: 0, endS: round3(durationS) }];
  }
  return spansArg.split(",").map((raw) => {
    const s = raw.trim();
    const m = /^([\d.]+):([\d.]+)$/.exec(s);
    if (!m) throw new Error(`--spans wants <start>:<end> seconds, comma-separated; got "${s}"`);
    const startS = Number(m[1]);
    const endS = Number(m[2]);
    if (!(endS > startS)) throw new Error(`--spans window end must exceed its start, got "${s}"`);
    return { startS: round3(startS), endS: round3(endS) };
  });
}

// ── ffmpeg argv (pure) ────────────────────────────────────────────────────────

// One SEEK-BEFORE-DECODE window per span (same reasoning as windowExtractArgs in
// jen-frames-ffmpeg.mjs: -ss/-t before -i seeks instead of decoding-and-discarding
// the head of the clip). `-start_number` lets consecutive spans land in ONE
// continuously-numbered directory rather than needing a per-span subfolder — the
// frame number in the filename is then the same number the manifest's per-frame
// index uses, with nothing to translate between them.
export function sweepArgs({ video, startS, durationS, fps, width, outDir, pattern, startNumber }) {
  const filters = [`fps=${fps}`];
  if (width) filters.push(`scale=${width}:-2`);
  return [
    "-y",
    "-hide_banner",
    "-ss",
    String(startS),
    "-t",
    String(durationS),
    "-i",
    video,
    "-vf",
    filters.join(","),
    "-start_number",
    String(startNumber),
    "-an",
    join(outDir, pattern),
  ];
}

// ── IO: probe, hash, run one ffmpeg sweep ────────────────────────────────────

function defaultProbe(video) {
  const preflight = ffmpegPreflight();
  const bin = preflight.ok ? deriveFfprobeBin(preflight.bin) : "ffprobe";
  const out = execFileSync(bin, probeArgs(video), { encoding: "utf8" });
  return parseProbeJson(out);
}

// ffprobe ships beside ffmpeg on every installer this project's ffmpeg discovery
// already covers, so an ffmpeg found via FFMPEG_BIN or PATH is the strongest
// signal of where ffprobe lives too — reusing that discovery instead of running
// a second, independent search.
export function deriveFfprobeBin(ffmpegBin) {
  if (!/[\\/]/.test(ffmpegBin)) return process.platform === "win32" ? "ffprobe.exe" : "ffprobe";
  return ffmpegBin.replace(/ffmpeg(\.exe)?$/i, (_m, ext) => `ffprobe${ext ?? ""}`);
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function defaultRun(bin, args) {
  execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

// Frames actually written starting at `from`, measured off the filesystem rather
// than predicted from duration*fps — ffmpeg's fps filter rounding is not worth
// re-deriving when the ground truth is one existsSync loop away (skill rule 10:
// take counts in-process, never by guessing).
function countSequentialFrom(outDir, clipId, slug, from) {
  let n = from;
  while (existsSync(join(outDir, frameFileName({ clipId, slug, frame: n })))) n++;
  return n - from;
}

// Delete only THIS extraction's own frame files before a fresh run, so a prior
// partial/failed sweep of the SAME extraction can never leave stale high-numbered
// files that a shorter re-run's countSequentialFrom would misread as still current.
// Never touches another extraction's files, which share the directory but not the
// clipId+slug prefix.
function clearOwnFrames(outDir, clipId, slug) {
  if (!existsSync(outDir)) return;
  const prefix = framePrefix({ clipId, slug });
  for (const name of readdirSync(outDir))
    if (name.startsWith(prefix) && name.endsWith(".png")) unlinkSync(join(outDir, name));
}

// ── the sweep itself ──────────────────────────────────────────────────────────

export async function sweepClip({
  video,
  clipId,
  fpsArg,
  widthArg,
  spansArg,
  outDir,
  preflight = ffmpegPreflight(),
  probe = defaultProbe,
  run = defaultRun,
  hashFile = sha256File,
  now = () => new Date().toISOString(),
  log = () => {},
  registryPath = EXTRACTIONS_REGISTRY,
}) {
  if (!preflight.ok) throw new Error(`${preflight.reason}. ${preflight.hint}`);
  const absVideo = resolve(video);
  if (!existsSync(absVideo)) throw new Error(`video not found: ${absVideo}`);

  const info = probe(absVideo);
  if (!(info.width > 0) || !(info.height > 0))
    throw new Error(`ffprobe reported no width/height for ${absVideo}`);
  const { fps, source: fpsSource } = resolveFps(fpsArg, info);
  const { label: widthLabel, width, height } = resolveWidth(widthArg, info.width, info.height);
  const spans = resolveSpans(spansArg, info.durationS);
  const slug = extractionSlug({ widthLabel, fps });
  const extraction = extractionName({ clipId, widthLabel, fps, width, height });
  const pattern = framePattern({ clipId, slug });

  mkdirSync(outDir, { recursive: true });
  clearOwnFrames(outDir, clipId, slug);

  const argvBySpan = [];
  const spanRecords = [];
  const frames = [];
  let cursor = 1; // ffmpeg's own image2 numbering starts at 1 (jen-frames-ffmpeg.mjs convention)
  for (const span of spans) {
    const durationS = round3(span.endS - span.startS);
    const argv = sweepArgs({
      video: absVideo,
      startS: span.startS,
      durationS,
      fps,
      width: width !== info.width || height !== info.height ? width : null,
      outDir,
      pattern,
      startNumber: cursor,
    });
    argvBySpan.push(argv);
    run(preflight.bin, argv);
    const count = countSequentialFrom(outDir, clipId, slug, cursor);
    for (let j = 0; j < count; j++) {
      const frame = cursor + j;
      frames.push({
        frame,
        file: frameFileName({ clipId, slug, frame }),
        tS: round3(span.startS + j / fps),
      });
    }
    spanRecords.push({ ...span, startFrame: count ? cursor : null, frameCount: count });
    log(
      `${clipId} ${span.startS}-${span.endS}s: ${count} frames @ ${fps}fps -> starting #${cursor}`,
    );
    cursor += count;
  }

  const manifest = {
    extraction,
    clipId,
    sourceVideo: absVideo,
    sourceSha256: hashFile(absVideo),
    fpsRequested: fpsArg ?? "native",
    fpsSource,
    fpsNominal: info.rFrameRate, // container's declared r_frame_rate — NEVER used for timing math
    fpsAverage: info.avgFrameRate, // the true measured rate (VFR-honest)
    fpsExtraction: fps, // the CFR rate this sweep actually used
    widthLabel,
    width,
    height,
    sourceWidth: info.width,
    sourceHeight: info.height,
    sourceDurationS: info.durationS,
    frameCount: frames.length,
    spans: spanRecords,
    outDir: resolve(outDir),
    namingPattern: pattern,
    ffmpegArgv: argvBySpan,
    createdAtUtc: now(),
    frames, // the load-bearing part: frame number -> presentation timestamp (s)
  };

  const manifestPath = join(outDir, "extraction-manifest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  registerExtraction(manifest, registryPath);
  return { manifest, manifestPath };
}

// ── central registry ──────────────────────────────────────────────────────────

function readRegistry(registryPath = EXTRACTIONS_REGISTRY) {
  if (!existsSync(registryPath)) return {};
  try {
    return JSON.parse(readFileSync(registryPath, "utf8"));
  } catch {
    return {};
  }
}

// ── the registry write is LOCKED and ATOMIC ──────────────────────────────────
// This used to be a bare read-modify-write, and both halves of that were defects on a path
// that can now be pointed anywhere (--registry): two concurrent sweeps against one registry
// LOST a manifest, and a crash mid-write left truncated JSON that readRegistry's catch reads
// as {} — so the next write DELETED every registered extraction. Fixed at the single writer,
// so the reference lane's own registry gets the same protection.
const LOCK_RETRY_MS = 50;
const LOCK_TIMEOUT_MS = 5000;
// A lock is only ever broken when it is BOTH timed out and this old. A fresh lock is waited
// on and then refused — never stolen — so a slow sweep cannot lose its write to an impatient
// one; a lock left behind by a killed process cannot block every future run either.
const LOCK_STALE_MS = 60_000;

// Zero-dep synchronous sleep: no busy-wait, no dependency, identical on Windows/Linux/macOS.
const sleepSync = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// `wx` is an atomic exclusive create on every platform, which is the whole primitive — no
// flock, nothing POSIX-only. Returns the lock path for the caller to release.
export function acquireRegistryLock(registryPath, log = (line) => console.error(`[!] ${line}`)) {
  const lockPath = `${registryPath}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let breaks = 0;
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx");
      writeSync(fd, JSON.stringify({ pid: process.pid, startedAtUtc: new Date().toISOString() }));
      closeSync(fd);
      return lockPath;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      if (Date.now() < deadline) {
        sleepSync(LOCK_RETRY_MS);
        continue;
      }
      const st = statSync(lockPath, { throwIfNoEntry: false });
      // The holder released it between our create and our stat — retry, bounded.
      if (!st) {
        if (++breaks > 5) throw new Error(`could not take the registry lock ${lockPath}`);
        continue;
      }
      const ageS = Math.round((Date.now() - st.mtimeMs) / 1000);
      if (Date.now() - st.mtimeMs < LOCK_STALE_MS)
        throw new Error(
          `registry lock ${lockPath} is held by another run (${ageS}s old) — gave up after ${LOCK_TIMEOUT_MS}ms`,
        );
      let held = "unknown holder";
      try {
        held = readFileSync(lockPath, "utf8").trim();
      } catch {}
      log(`broke a stale registry lock (${ageS}s old, held by ${held}): ${lockPath}`);
      try {
        unlinkSync(lockPath);
      } catch {}
      if (++breaks > 5) throw new Error(`could not take the registry lock ${lockPath}`);
    }
  }
}

export function releaseRegistryLock(lockPath) {
  try {
    unlinkSync(lockPath);
  } catch {}
}

// Write beside the target, then rename over it. `rename` is atomic within a filesystem on
// Windows, Linux and macOS, and Node's renameSync replaces an existing file on all three, so
// a reader never sees a half-written registry and a crash never truncates the live one.
function writeRegistryAtomic(registryPath, reg) {
  const tmpPath = `${registryPath}.tmp-${process.pid}`;
  writeFileSync(tmpPath, `${JSON.stringify(reg, null, 2)}\n`);
  try {
    renameSync(tmpPath, registryPath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

// Keyed by extraction NAME so a second identical sweep overwrites its own entry
// (reproducible, not duplicated) and a genuinely different sweep gets its own key
// (extractionName already guarantees the two can never collide).
export function registerExtraction(manifest, registryPath = EXTRACTIONS_REGISTRY) {
  mkdirSync(dirname(registryPath), { recursive: true });
  const lockPath = acquireRegistryLock(registryPath);
  try {
    const reg = readRegistry(registryPath);
    reg[manifest.extraction] = manifest;
    writeRegistryAtomic(registryPath, reg);
    return reg;
  } finally {
    releaseRegistryLock(lockPath);
  }
}

export function listExtractions(registryPath = EXTRACTIONS_REGISTRY) {
  return readRegistry(registryPath);
}

// Re-reads the manifest, confirms the source clip's bytes still hash the same
// (a re-encode or swap is detectable, not silently trusted) and that the frame
// COUNT on disk still matches what was recorded. Never trusts either without
// re-measuring — a stamp nobody re-checks is exactly the "silently wrong" shape
// the four-part citation contract exists to rule out.
export function verifyExtraction(
  name,
  { registryPath = EXTRACTIONS_REGISTRY, hashFile = sha256File } = {},
) {
  const reg = readRegistry(registryPath);
  const m = reg[name];
  if (!m) return { ok: false, reason: `"${name}" is not a registered extraction` };
  if (!existsSync(m.sourceVideo))
    return { ok: false, reason: `source video no longer at ${m.sourceVideo}` };
  const sha = hashFile(m.sourceVideo);
  if (sha !== m.sourceSha256)
    return {
      ok: false,
      reason: `source video content changed since this extraction (sha256 was ${m.sourceSha256}, is now ${sha}) — a re-encoded or swapped clip must not silently keep citing the old frames`,
    };
  if (!existsSync(m.outDir))
    return { ok: false, reason: `extraction directory missing: ${m.outDir}` };
  const onDisk = readdirSync(m.outDir).filter(
    (n) =>
      n.startsWith(
        framePrefix({
          clipId: m.clipId,
          slug: extractionSlug({ widthLabel: m.widthLabel, fps: m.fpsExtraction }),
        }),
      ) && n.endsWith(".png"),
  ).length;
  if (onDisk !== m.frameCount)
    return {
      ok: false,
      reason: `frame count on disk (${onDisk}) does not match the manifest (${m.frameCount}) — the extraction was edited or partially deleted after being stamped`,
    };
  return { ok: true, extraction: name, frameCount: m.frameCount, outDir: m.outDir };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

export const SWEEP_FLAGS = new Set([
  "video",
  "clip-id",
  "fps",
  "width",
  "spans",
  "out-dir",
  "verify",
  "verify-cited",
  "measurements",
  "list",
  // The shortest event (ms) a reader intends to measure from this sweep. A frame period coarser than
  // this cannot see the event, so the sweep is refused (footage-sweep-rate.framePeriodProblem).
  "min-event-ms",
  // Which registry this sweep registers into. Defaults to EXTRACTIONS_REGISTRY, so the
  // reference lane is unchanged; a per-read registry (paths.mjs videoReadExtractions) keeps
  // an unrelated read out of the reference game's clip corpus. NOT an env var on purpose:
  // an env var would change what `scope-state-cli.mjs migrate-reference-clips` folds in
  // without appearing in the command line — the same silent-basis failure the four-part
  // citation exists to prevent.
  "registry",
]);
const SWEEP_BOOLEANS = new Set(["list", "verify-cited"]);

// The extractions a measurement ledger's four-part citations actually REST ON. Read off the
// citations rather than off the registry, for the same reason reference-route.mjs reads cited CLIPS
// that way: the registry answers "what was extracted", and the question that matters is "what is
// being cited" — an extraction nothing cites is inert, and a citation with no extraction behind it
// is the defect. An absent or unreadable ledger yields an empty set, which is reported UNVERIFIABLE
// rather than passed over.
export function citedExtractions(measurementsPath) {
  const out = new Set();
  let doc = null;
  try {
    doc = JSON.parse(readFileSync(measurementsPath, "utf8"));
  } catch {
    return out;
  }
  for (const m of Array.isArray(doc?.measurements) ? doc.measurements : []) {
    const e = m?.citation?.extraction;
    if (typeof e === "string" && e.trim()) out.add(e.trim());
  }
  return out;
}

/**
 * THE ABSENCE OF AN EXTRACTION, MADE VISIBLE. See this file's header for why the producer stays
 * hand-run and only its absence is automated.
 *
 *   pass          every cited extraction verified against its source video and its frames on disk
 *   fail          at least one cited extraction no longer resolves — the citation is now a fiction
 *   unverifiable  the ledger cites NO extraction, so nothing has asked this producer for anything.
 *                 0 of 0 verifying is an unasked question, never a clean bill of health.
 */
export function verifyCitedVerdict(measurementsPath, opts = {}) {
  const cited = [...citedExtractions(measurementsPath)].sort();
  if (cited.length === 0)
    return unverifiable(
      `no measurement in ${measurementsPath} cites an extraction, so no frame set has been produced or asked to resolve — this route proceeded with NO extraction and that is UNVERIFIED, not a pass`,
      { of: 0, unit: "cited extraction(s) verified" },
    );
  const results = cited.map((name) => ({ name, r: verifyExtraction(name, opts) }));
  const bad = results.filter((x) => !x.r.ok);
  if (bad.length)
    return verdict({
      status: "fail",
      checked: cited.length - bad.length,
      of: cited.length,
      unit: "cited extraction(s) verified",
      reason: bad.map((b) => `"${b.name}": ${b.r.reason}`).join("; "),
    });
  return verdict({
    status: "pass",
    checked: cited.length,
    of: cited.length,
    unit: "cited extraction(s) verified",
    detail: results.map((x) => `${x.name} (${x.r.frameCount} frames)`).join(", "),
  });
}

// Same unrecognised-flag discipline as footage-camera.mjs / footage-quality.mjs —
// gap-log G8: a silently-swallowed flag produced a plausible-looking wrong answer
// on footage-clips.mjs, and that failure shape is refused everywhere on this path.
export function unknownFlags(argv, known = SWEEP_FLAGS, booleans = SWEEP_BOOLEANS) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const name = token.slice(2).split("=")[0];
    if (!known.has(name)) {
      out.push(token);
      continue;
    }
    if (!booleans.has(name) && !token.includes("=")) i++;
  }
  return out;
}

// The CLI driver (usage, argv, the sweep/verify/list operations) lives in footage-sweep-cli.mjs
// (300-line cap); it statically imports this module, so the entry guard reaches it by dynamic import
// to avoid a cycle.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  import("./footage-sweep-cli.mjs").then((m) => m.main(process.argv.slice(2)));
}
