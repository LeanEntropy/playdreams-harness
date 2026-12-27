#!/usr/bin/env node
// reference-corpus — THE RESOLUTION LAYER for a multi-clip footage corpus: where a cited frame
// actually IS, how to get it back when it is gone, and one consistent name for a clip's analysis.
//
// THE DEFECT THIS EXISTS AGAINST, measured on this project rather than imagined:
//   - `.playdreams/var/reference/frames/` holds 733 PNGs, 590 of them bare `f_NNN.png` — the exact
//     un-clip-qualified naming footage-sweep.mjs was built to make impossible;
//   - `frames/sweeps/` contains ONE directory (clip-02) holding a manifest and ZERO PNGs;
//   - so 0 of 7 clips have a persisted canonical sweep, and most ledger citations resolve to nothing;
//   - the canonical sweeps DO exist, in a session scratchpad (~17,000 frames, 28 GB) that dies with
//     the session.
//
// AND THE THING NOT TO DO ABOUT IT: copy 28 GB into the repository. What has to be persisted is the
// ABILITY TO RESOLVE, not the pixels. Every extraction already records its source path, its source
// sha256 and the exact `ffmpegArgv` that produced it, so a sweep is a pure function of a file that
// still exists. This module makes that function runnable: it says which clips can be resolved right
// now, which can be restored, and which cannot be either — and it refuses to guess the difference.
//
// AND THE SECOND THING NOT TO DO: believe a filename. Counting `f_*.png` entries in a directory
// answers "is something there", never "is it the SAME something the measurements were taken from".
// A re-encode, a truncated copy, a half-finished ffmpeg run and a swapped sweep all leave a
// directory whose file COUNT is perfect. So the corpus carries a byte witness: a deterministic
// sample of frames is sha256'd and recorded in `frame-roots.json`, and `--verify` re-hashes that
// sample. This is the only part of this module that reads the frames themselves rather than their
// names — and it is byte-level, NOT decoded-pixel-level: it proves the file is the same file, it
// does not interpret what is in the picture.
//
// CLI:
//   node reference-corpus.mjs --verify [--root <dir>] [--record-digests] [--require-digests]
//   node reference-corpus.mjs --resolve clip-01:870
//   node reference-corpus.mjs --resolve clip-01__native29p6__f_00870.png
//   node reference-corpus.mjs --regenerate [--clip clip-03] [--dir <root>] [--apply]
//   node reference-corpus.mjs --check-analyses
//   node reference-corpus.mjs --migrate-analyses [--apply]
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import {
  EXTRACTIONS_REGISTRY,
  HARNESS_ROOT,
  REFERENCE_ANALYSIS_DIR,
  REFERENCE_DIR,
  REFERENCE_FRAME_ROOTS,
  REFERENCE_SWEEPS_DIR,
  referenceAnalysisPath,
} from "./paths.mjs";

export const SCHEMA_VERSION = 1;

// present      — the frames are on disk under a root that will still be there tomorrow
// volatile     — every frame is on disk, and ONLY under a root that dies with the session (a
//                scratchpad, an OS temp dir, a per-session upload dir). This state exists because
//                the honest answer changes by the hour: measured 2026-08-17, all seven of this
//                project's sweeps resolved — from a session scratchpad holding ~17,000 frames and
//                28 GB. "Resolves right now" and "is persisted" are different claims, and collapsing
//                them is how a corpus reads as fine on the day it is checked and as gone the day it
//                is needed. It is NOT a pass.
// partial      — a root holds SOME of them; a partial sweep is not a sweep, and saying so is the
//                whole point: a citation into the missing half fails at read time, not at check time
// regenerable  — no durable frames, but the source video is present and the ffmpeg argv was recorded
// unresolvable — neither. The citation is a name for something nobody can look at.
export const SWEEP_STATES = ["present", "volatile", "partial", "regenerable", "unresolvable"];

// THREE OUTCOMES, NOT TWO — reused from conformance-run.mjs rather than reinvented. A verify run
// with nothing registered has neither passed nor failed; see the `--verify` exit block below for
// why collapsing that into 0 was the defect.
export const EXIT = { pass: 0, fail: 1, unverifiable: 2 };

// A root nobody should build a citation on. Deliberately conservative and PURELY LEXICAL: it names
// the three shapes this project actually produced — an agent scratchpad, the OS temp tree, and the
// per-session `.claude/uploads/<session-id>/` directory one source video still lives in.
export function isVolatileRoot(p, _env = process.env) {
  const s = String(p ?? "")
    .replace(/\\/g, "/")
    .toLowerCase();
  if (!s) return false;
  const tmp = String(tmpdir()).replace(/\\/g, "/").toLowerCase();
  if (tmp && s.startsWith(tmp)) return true;
  return /\/scratchpad\/|\/appdata\/local\/temp\/|\/\.claude\/uploads\/|\/temp\/claude\//.test(
    `${s}/`,
  );
}

const readJson = (p) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

/** The frame-file prefix a manifest's own `namingPattern` implies. Derived, never re-guessed. */
export function framePrefixOf(manifest) {
  const pat = manifest?.namingPattern ?? "";
  const at = pat.indexOf("%");
  return at < 0 ? null : pat.slice(0, at);
}

/** The file name a (manifest, frame index) pair addresses. */
export function frameFileFor(manifest, frame) {
  const prefix = framePrefixOf(manifest);
  if (prefix == null || !Number.isInteger(frame)) return null;
  const width = Number((manifest.namingPattern.match(/%0(\d+)d/) ?? [])[1] ?? 5);
  return `${prefix}${String(frame).padStart(width, "0")}.png`;
}

/**
 * Where a clip's frames might be, in the order they are believed.
 *
 * The RECORDED outDir comes first because it is what the manifest actually attests; the in-project
 * sweeps dir second because that is where a persisted sweep belongs; registered roots after that.
 * Nothing here is a guess about a directory that was never written down.
 */
export function frameRoots(manifest, { extraRoots = [], registered = {} } = {}) {
  const out = [];
  const push = (p) => {
    if (p && !out.includes(p)) out.push(p);
  };
  push(manifest?.outDir);
  push(path.join(REFERENCE_SWEEPS_DIR, manifest?.clipId ?? ""));
  for (const r of registered?.[manifest?.clipId] ?? []) push(r);
  for (const r of extraRoots) push(path.join(r, manifest?.clipId ?? ""));
  for (const r of extraRoots) push(r);
  return out;
}

function countFrames(dir, prefix, listDir) {
  try {
    return listDir(dir).filter((n) => n.startsWith(prefix) && n.endsWith(".png")).length;
  } catch {
    return 0;
  }
}

/**
 * The resolution verdict for ONE clip. Every dependency is injectable so the tests can freeze a
 * corpus without a filesystem, and so a check can be demonstrated FIRING before it is trusted.
 */
export function sweepStatus(
  manifest,
  { extraRoots = [], registered = {}, listDir = readdirSync, exists = existsSync } = {},
) {
  const prefix = framePrefixOf(manifest);
  const expected = manifest?.frameCount ?? 0;
  const roots = frameRoots(manifest, { extraRoots, registered });
  const scans = [];
  if (prefix != null)
    for (const r of roots) {
      const found = countFrames(r, prefix, listDir);
      if (found > 0) scans.push({ root: r, found, volatile: isVolatileRoot(r) });
    }
  const complete = (x) => expected > 0 && x.found >= expected;
  // A DURABLE complete root wins over a volatile one even when the volatile one was recorded first:
  // the question this answers is "will this citation still resolve", not "where did it come from".
  const best =
    scans.filter((x) => complete(x) && !x.volatile)[0] ??
    scans.filter((x) => complete(x))[0] ??
    scans.sort((a, b) => b.found - a.found)[0] ??
    null;

  const sourcePresent = !!manifest?.sourceVideo && exists(manifest.sourceVideo);
  const sourceVolatile = isVolatileRoot(manifest?.sourceVideo);
  const argvRecorded = Array.isArray(manifest?.ffmpegArgv) && manifest.ffmpegArgv.length > 0;

  let state;
  if (best && complete(best)) state = best.volatile ? "volatile" : "present";
  else if (best) state = "partial";
  else if (sourcePresent && argvRecorded) state = "regenerable";
  else state = "unresolvable";

  const reason =
    state === "present"
      ? `${best.found} frame(s) at ${best.root}`
      : state === "volatile"
        ? `all ${best.found} frames resolve, but ONLY from ${best.root} — a session scratchpad that dies with the session. The corpus reads as fine today and is gone the day it is cited. Persist it with \`--regenerate --clip ${manifest?.clipId} --dir <durable> --apply\`.`
        : state === "partial"
          ? `${best.root} holds ${best.found} of ${expected} frames — a partial sweep resolves some citations and silently fails the rest`
          : state === "regenerable"
            ? `no frames on disk; the source (${manifest.sourceVideo}) is present and the extraction argv was recorded, so the sweep is a pure function of a file that still exists${sourceVolatile ? " — though the SOURCE itself sits in a per-session directory, so this restore path is at risk too" : ""}`
            : `no frames on disk and ${sourcePresent ? "no recorded ffmpeg argv" : `the source video is gone (${manifest?.sourceVideo ?? "no path recorded"})`} — nothing can restore this clip's frames`;

  return {
    clipId: manifest?.clipId ?? null,
    extraction: manifest?.extraction ?? null,
    state,
    expected,
    found: best?.found ?? 0,
    root: best?.root ?? null,
    rootsTried: roots,
    durableRoots: scans.filter((x) => complete(x) && !x.volatile).map((x) => x.root),
    sourcePresent,
    sourceVolatile,
    argvRecorded,
    reason,
  };
}

/** The whole-corpus report. `problems` is what a gate reads; `clips` is what a human reads. */
export function corpusReport(extractions = {}, opts = {}) {
  const clips = Object.values(extractions ?? {})
    .filter((m) => m?.clipId)
    .sort((a, b) => String(a.clipId).localeCompare(String(b.clipId)))
    .map((m) => sweepStatus(m, opts));
  const counts = { total: clips.length };
  for (const s of SWEEP_STATES) counts[s] = clips.filter((c) => c.state === s).length;
  const problems = clips
    .filter((c) => c.state !== "present")
    .map(
      (c) =>
        `clip ${c.clipId} sweep ${c.state.toUpperCase()}: ${c.reason}${c.state === "regenerable" || c.state === "partial" ? ` — restore with \`reference-corpus.mjs --regenerate --clip ${c.clipId} --dir <durable> --apply\`` : ""}`,
    );
  return { ok: counts.present === counts.total && counts.total > 0, counts, clips, problems };
}

/**
 * Resolve a citation to a real file.
 *
 * Accepts `clip-01:870`, `clip-01:f_00870`, or a full frame filename. Returns the absolute path when
 * it exists, and otherwise says WHY and what would fix it — a resolver that answers "no" without a
 * restore path is just a second way to be stuck.
 */
export function resolveFrame(citation, extractions = {}, opts = {}) {
  const byClip = new Map();
  for (const m of Object.values(extractions ?? {})) if (m?.clipId) byClip.set(m.clipId, m);

  let clipId = null;
  let frame = null;
  const s = String(citation ?? "");
  const colon = s.match(/^([a-z][a-z0-9-]*):(?:f_)?(\d+)$/i);
  if (colon) {
    clipId = colon[1];
    frame = Number(colon[2]);
  } else {
    const file = s.match(/^([a-z][a-z0-9-]*?)__[^/\\]*?f_(\d+)\.png$/i);
    if (file) {
      clipId = file[1];
      frame = Number(file[2]);
    }
  }
  if (!clipId || !Number.isInteger(frame))
    return {
      ok: false,
      reason: `"${s}" is not a resolvable citation — use "clip-01:870" or a full frame filename ("clip-01__native29p6__f_00870.png")`,
    };

  const m = byClip.get(clipId);
  if (!m) return { ok: false, clipId, frame, reason: `clip "${clipId}" has no stamped extraction` };
  if (frame < 1 || frame > (m.frameCount ?? 0))
    return {
      ok: false,
      clipId,
      frame,
      reason: `frame ${frame} is outside ${clipId}'s extraction (1..${m.frameCount}) — a citation past the end of the sweep reads as exact and points at nothing`,
    };

  const file = frameFileFor(m, frame);
  const status = sweepStatus(m, opts);
  const exists = opts.exists ?? existsSync;
  // Durable roots first: when the same frame exists both in a scratchpad and on a real disk, the
  // answer a caller records should be the one that will still be there next week.
  const ordered = [
    ...status.rootsTried.filter((r) => !isVolatileRoot(r)),
    ...status.rootsTried.filter((r) => isVolatileRoot(r)),
  ];
  for (const root of ordered) {
    const p = path.join(root, file);
    if (exists(p))
      return {
        ok: true,
        clipId,
        frame,
        file,
        path: path.resolve(p),
        extraction: m.extraction,
        // Reported, never hidden: a resolvable-but-volatile hit is a citation with an expiry date.
        volatile: isVolatileRoot(root),
      };
  }
  return {
    ok: false,
    clipId,
    frame,
    file,
    sweep: status.state,
    reason: `${file} is not on disk under any known root (${status.rootsTried.join(", ")}) — sweep state is ${status.state}: ${status.reason}`,
    restore:
      status.state === "regenerable"
        ? `node .playdreams/scripts/reference-corpus.mjs --regenerate --clip ${clipId} --apply`
        : null,
  };
}

// ── regeneration ─────────────────────────────────────────────────────────────

// The DEFAULT target is the project's own sweeps dir (PlayDreams never stores project data outside
// the project). It is gitignored with the rest of var/reference/: the tracked artifact is the ROOT
// INDEX (frame-roots.json) plus the manifests — the ability to resolve, not the pixels.
export function defaultSweepRoot(env = process.env, root = HARNESS_ROOT) {
  return env.PD_SWEEP_ROOT || path.join(root, REFERENCE_SWEEPS_DIR);
}

/**
 * The recorded argv, retargeted at a new directory. DETERMINISTIC: every flag the original sweep
 * used (-ss, -t, -vf fps=…, -start_number) is reused verbatim, so a restored sweep is the same
 * sweep. The output element is replaced only when it actually ends with the manifest's own naming
 * pattern — if it does not, this refuses rather than rewriting an argument it does not understand.
 */
export function regenerateArgv(manifest, targetDir) {
  const pattern = manifest?.namingPattern;
  if (!pattern) throw new Error(`${manifest?.clipId ?? "clip"}: manifest records no namingPattern`);
  const out = [];
  for (const argv of manifest.ffmpegArgv ?? []) {
    const copy = [...argv];
    const last = copy[copy.length - 1];
    if (typeof last !== "string" || !last.endsWith(pattern))
      throw new Error(
        `${manifest.clipId}: the recorded argv does not end with its own output pattern (${pattern}) — refusing to guess which argument is the output`,
      );
    copy[copy.length - 1] = path.join(targetDir, pattern);
    out.push(copy);
  }
  if (!out.length)
    throw new Error(`${manifest?.clipId ?? "clip"}: no recorded ffmpegArgv to replay`);
  return out;
}

// ── the byte witness ─────────────────────────────────────────────────────────

// Eight frames. Enough that a partial re-encode, a truncated copy or a swapped sweep is caught with
// near-certainty, cheap enough to run on every `--verify` (8 reads per clip against 17,119 files),
// and DETERMINISTIC so a digest recorded today is comparable with one taken next year.
export const DIGEST_SAMPLE_N = 8;

/**
 * Which frames to witness. Always includes the FIRST and the LAST — the two an interrupted ffmpeg
 * run is most likely to differ on — with the rest spread evenly between them. Pure function of
 * (frameCount, n), so the sample is reproducible without storing the indices.
 */
export function sampleFrameIndices(frameCount, n = DIGEST_SAMPLE_N) {
  const total = Number.isInteger(frameCount) ? frameCount : Number(frameCount);
  if (!Number.isFinite(total) || total < 1) return [];
  const k = Math.max(1, Math.min(Math.trunc(n) || 1, total));
  if (k === 1) return [1];
  const out = [];
  for (let i = 0; i < k; i++) out.push(1 + Math.round((i * (total - 1)) / (k - 1)));
  return [...new Set(out)].sort((a, b) => a - b);
}

/**
 * Hash the sampled frames of one clip under one root. A frame that cannot be read is reported in
 * `missing` rather than skipped: an unreadable frame is evidence, and a witness that quietly hashes
 * whatever happened to open is the vacuous pass this whole module exists against.
 */
export function frameDigestSample(
  manifest,
  root,
  { n = DIGEST_SAMPLE_N, readFile = readFileSync } = {},
) {
  const frames = [];
  const missing = [];
  for (const idx of sampleFrameIndices(manifest?.frameCount, n)) {
    const file = frameFileFor(manifest, idx);
    if (!file) continue;
    const p = path.join(root ?? "", file);
    try {
      frames.push({
        frame: idx,
        file,
        sha256: createHash("sha256").update(readFile(p)).digest("hex"),
      });
    } catch {
      missing.push({ frame: idx, file });
    }
  }
  return {
    clipId: manifest?.clipId ?? null,
    root: root ?? null,
    rootVolatile: isVolatileRoot(root),
    algorithm: "sha256",
    frameCount: manifest?.frameCount ?? null,
    n: frames.length + missing.length,
    frames,
    missing,
  };
}

// unrecorded — nobody has ever witnessed this sweep's bytes. NOT a pass, and deliberately not a
//              failure either: it is the honest state of a corpus that predates this check.
// match      — every witnessed frame hashes to what was recorded.
// mismatch   — at least one frame's bytes differ, or a witnessed frame is now unreadable. The
//              directory may still hold the right NUMBER of files, which is exactly the case a
//              filename count cannot see.
export const DIGEST_STATES = ["unrecorded", "match", "mismatch"];

/** Compare a recorded witness against one taken now. Never mutates either. */
export function digestVerdict(recorded, observed) {
  const rec = Array.isArray(recorded?.frames) ? recorded.frames : [];
  if (!rec.length)
    return {
      state: "unrecorded",
      checked: 0,
      mismatches: [],
      unreadable: [],
      reason:
        "no frame digests are recorded for this clip — its bytes have never been witnessed, so a directory holding the right NUMBER of files is not thereby the sweep the citations were taken from. Record one with `--verify --record-digests`.",
    };
  const now = new Map((observed?.frames ?? []).map((f) => [f.frame, f]));
  const mismatches = [];
  const unreadable = [];
  for (const r of rec) {
    const o = now.get(r.frame);
    if (!o) {
      unreadable.push({ frame: r.frame, file: r.file });
      continue;
    }
    if (o.sha256 !== r.sha256)
      mismatches.push({ frame: r.frame, file: r.file, recorded: r.sha256, observed: o.sha256 });
  }
  const bad = mismatches.length + unreadable.length;
  return {
    state: bad ? "mismatch" : "match",
    checked: rec.length - unreadable.length,
    mismatches,
    unreadable,
    algorithm: recorded?.algorithm ?? "sha256",
    reason: bad
      ? `${mismatches.length} frame(s) differ from their recorded sha256 and ${unreadable.length} could not be read${mismatches.length ? ` (first: ${mismatches[0].file} recorded ${mismatches[0].recorded.slice(0, 12)}… observed ${mismatches[0].observed.slice(0, 12)}…)` : ""} — this root holds files with the right names and NOT the bytes the measurements were taken from`
      : `${rec.length} sampled frame(s) hash byte-identical to the recorded witness`,
  };
}

/**
 * The whole-corpus byte check. `previous` is the digests already recorded (from frame-roots.json).
 * Returns one verdict per clip that has a resolvable root, plus the fresh samples so the caller can
 * persist them when asked. A clip with no root is not sampled — there is nothing to hash, and
 * `sweepStatus` has already said so in language a reader can act on.
 */
export function corpusDigestReport(
  report,
  extractions = {},
  { previous = {}, n = DIGEST_SAMPLE_N, readFile = readFileSync } = {},
) {
  const clips = [];
  for (const c of report?.clips ?? []) {
    if (!c.root) continue;
    const m = Object.values(extractions ?? {}).find((x) => x?.clipId === c.clipId);
    if (!m) continue;
    const observed = frameDigestSample(m, c.root, { n, readFile });
    clips.push({
      clipId: c.clipId,
      sweepState: c.state,
      observed,
      verdict: digestVerdict(previous?.[c.clipId], observed),
    });
  }
  const problems = clips
    .filter((c) => c.verdict.state === "mismatch")
    .map((c) => `clip ${c.clipId} BYTE MISMATCH at ${c.observed.root}: ${c.verdict.reason}`);
  const unrecorded = clips.filter((c) => c.verdict.state === "unrecorded").map((c) => c.clipId);
  return { clips, problems, unrecorded, ok: problems.length === 0 };
}

/** Root index: which directories actually hold which clip's frames, persisted and tracked. */
export function loadFrameRoots(p = REFERENCE_FRAME_ROOTS) {
  return readJson(p) ?? { schemaVersion: SCHEMA_VERSION, roots: {}, clips: {}, verifiedAt: null };
}

export function saveFrameRoots(doc, p = REFERENCE_FRAME_ROOTS) {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(doc, null, 2)}\n`);
  return doc;
}

// ── the analysis-sidecar convention ──────────────────────────────────────────

/**
 * Which analysis file belongs to which clip, decided by the VIDEO PATH each records — never by
 * parsing a filename. `footage-analysis-clip2.json` and `footage-analysis-clip03.json` are the same
 * idea spelled two ways, and a migration that trusts the spelling inherits the defect it is fixing.
 */
export function sameVideo(a, b) {
  const norm = (v) =>
    String(v ?? "")
      .replace(/\\/g, "/")
      .toLowerCase();
  return norm(a) !== "" && norm(a) === norm(b);
}

export function analysisSidecarPlan(sidecars = [], extractions = {}) {
  const clips = Object.values(extractions ?? {}).filter((m) => m?.clipId);
  const present = new Set(sidecars.map((s) => path.normalize(s.path)));
  const migrations = [];
  const superseded = [];
  const problems = [];
  const covered = new Set();
  for (const s of sidecars) {
    const base = path.basename(s.path);
    const owner = clips.find((m) => sameVideo(m.sourceVideo, s.doc?.video));
    if (!owner) {
      problems.push(
        `${base} records video ${s.doc?.video ?? "(none)"}, which matches no stamped extraction — an analysis whose clip cannot be identified cannot be filed under a clip id, and filing it by filename is how "clip2" and "clip03" came to mean the same thing`,
      );
      continue;
    }
    covered.add(owner.clipId);
    const target = referenceAnalysisPath(owner.clipId);
    if (path.normalize(s.path) === path.normalize(target)) continue; // already canonical
    // SUPERSEDED, NOT ORPHANED. The legacy files are deliberately left on disk rather than deleted:
    // `intake-state.json`'s tamper token attests `footage-analysis.json`'s exact bytes, and deleting
    // a file a working token stands on would invalidate a real, earned permission to tidy a
    // filename. Once the canonical counterpart exists, the old name is history, not a violation.
    if (present.has(path.normalize(target)))
      superseded.push({ path: s.path, clipId: owner.clipId, supersededBy: target });
    else migrations.push({ from: s.path, to: target, clipId: owner.clipId });
  }
  // Coverage is REPORTED, never treated as a naming defect: three of this project's clips genuinely
  // have no analysis, and calling an honest gap a violation is how gaps get papered over.
  const missing = clips.map((c) => c.clipId).filter((id) => !covered.has(id));
  return { migrations, superseded, problems, missing };
}

/**
 * Rewrite one analysis into the per-clip convention: stamped with its `clipId` and with its span ids
 * CLIP-QUALIFIED (gap-log G11). `legacySpanIds` keeps the old-name -> new-name map, so a document or
 * a state file that cited `span-07` can still be read forward rather than being orphaned.
 */
export function migrateAnalysisDoc(doc, clipId) {
  const spans = (doc?.spans ?? []).map((s) => ({
    ...s,
    id: s?.id && !String(s.id).startsWith(`${clipId}-`) ? `${clipId}-${s.id}` : s?.id,
    legacyId: s?.id ?? null,
  }));
  return {
    ...doc,
    clipId,
    spanIdsQualified: true,
    spans,
    legacySpanIds: Object.fromEntries(
      spans.filter((s) => s.legacyId).map((s) => [s.legacyId, s.id]),
    ),
    migratedFrom: doc?.migratedFrom ?? null,
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  loadEnvOrExit(process.cwd());
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const has = (n) => argv.includes(`--${n}`);
  const extractions = readJson(flag("extractions") ?? EXTRACTIONS_REGISTRY) ?? {};
  const rootsDoc = loadFrameRoots();
  const opts = {
    extraRoots: flag("root") ? [flag("root")] : [],
    registered: rootsDoc.roots ?? {},
  };

  if (has("resolve")) {
    const r = resolveFrame(flag("resolve"), extractions, opts);
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }

  if (has("check-analyses") || has("migrate-analyses")) {
    const dir = REFERENCE_DIR;
    const sidecars = [];
    for (const name of existsSync(dir) ? readdirSync(dir) : [])
      if (/^footage-analysis.*\.json$/.test(name))
        sidecars.push({ path: path.join(dir, name), doc: readJson(path.join(dir, name)) });
    for (const name of existsSync(REFERENCE_ANALYSIS_DIR)
      ? readdirSync(REFERENCE_ANALYSIS_DIR)
      : [])
      if (name.endsWith(".json"))
        sidecars.push({
          path: path.join(REFERENCE_ANALYSIS_DIR, name),
          doc: readJson(path.join(REFERENCE_ANALYSIS_DIR, name)),
        });
    const plan = analysisSidecarPlan(sidecars, extractions);
    for (const m of plan.migrations) console.log(`[corpus] ${path.basename(m.from)} -> ${m.to}`);
    for (const s of plan.superseded)
      console.log(
        `[corpus]     ${path.basename(s.path)} superseded by ${s.supersededBy} (kept: a working intake token attests its bytes)`,
      );
    for (const p of plan.problems) console.error(`[corpus] [X] ${p}`);
    if (plan.missing.length)
      console.log(
        `[corpus]     no analysis yet for: ${plan.missing.join(", ")} (a gap, not a defect)`,
      );
    if (has("migrate-analyses") && has("apply")) {
      mkdirSync(REFERENCE_ANALYSIS_DIR, { recursive: true });
      for (const m of plan.migrations) {
        const doc = migrateAnalysisDoc(readJson(m.from), m.clipId);
        doc.migratedFrom = path.relative(process.cwd(), m.from).replace(/\\/g, "/");
        writeFileSync(m.to, `${JSON.stringify(doc, null, 2)}\n`);
        console.log(`[corpus] [V] wrote ${m.to}`);
      }
    } else if (has("migrate-analyses")) {
      console.log("[corpus] dry run — pass --apply to write");
    }
    const bad = plan.problems.length || (has("check-analyses") && plan.migrations.length);
    if (has("check-analyses") && plan.migrations.length)
      console.error(
        `[corpus] [X] ${plan.migrations.length} analysis file(s) are not at the per-clip canonical path — an ad-hoc name per clip is how one corpus grew "footage-analysis.json", "-clip2", "-clip03" and "-clip04"`,
      );
    process.exit(bad ? 1 : 0);
  }

  if (has("regenerate")) {
    const only = flag("clip");
    const target = flag("dir") ?? defaultSweepRoot();
    const report = corpusReport(extractions, opts);
    const wanted = report.clips.filter(
      (c) => (!only || c.clipId === only) && c.state !== "present",
    );
    if (!wanted.length) {
      console.log("[corpus] nothing to regenerate — every requested clip already resolves");
      process.exit(0);
    }
    let failed = 0;
    for (const c of wanted) {
      const m = Object.values(extractions).find((x) => x.clipId === c.clipId);
      if (c.state === "unresolvable") {
        console.error(`[corpus] [X] ${c.clipId}: ${c.reason}`);
        failed++;
        continue;
      }
      const dir = path.join(target, c.clipId);
      let plan;
      try {
        plan = regenerateArgv(m, dir);
      } catch (e) {
        console.error(`[corpus] [X] ${e.message}`);
        failed++;
        continue;
      }
      if (!has("apply")) {
        console.log(`[corpus] ${c.clipId} -> ${dir} (${m.frameCount} frames)`);
        for (const a of plan) console.log(`  ffmpeg ${a.join(" ")}`);
        continue;
      }
      mkdirSync(dir, { recursive: true });
      const bin = process.env.FFMPEG_BIN || "ffmpeg";
      for (const a of plan) {
        const r = spawnSync(bin, a, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
        if (r.status !== 0) {
          console.error(`[corpus] [X] ${c.clipId}: ffmpeg exited ${r.status}\n${r.stderr ?? ""}`);
          failed++;
        }
      }
      const after = sweepStatus(m, { ...opts, extraRoots: [target] });
      console.log(
        `[corpus] ${c.clipId}: ${after.state} (${after.found}/${after.expected}) at ${dir}`,
      );
      // "Regeneration is byte-identical" was a one-off experiment run by hand on clip-05. Here it
      // is the tool's own assertion: when a witness exists, a restored sweep that does not hash to
      // it FAILS, because a restore that silently produces different pixels is worse than none.
      const witness = rootsDoc.clips?.[c.clipId]?.frameDigests;
      if (Array.isArray(witness?.frames) && witness.frames.length) {
        const v = digestVerdict(witness, frameDigestSample(m, dir));
        console.log(`[corpus]     byte witness: ${v.state} — ${v.reason}`);
        if (v.state === "mismatch") failed++;
      } else {
        console.log(
          `[corpus]     byte witness: none recorded for ${c.clipId} — the restore is UNVERIFIED against the frames the ledger was built on. Record one while a sweep still resolves (\`--verify --record-digests\`).`,
        );
      }
      // A volatile target is a legitimate thing to regenerate INTO (it is fast and free), but it is
      // not a root worth remembering — an index of directories that will not exist next week is the
      // exact failure this index exists to prevent.
      if (!isVolatileRoot(dir))
        rootsDoc.roots[c.clipId] = [...new Set([...(rootsDoc.roots[c.clipId] ?? []), dir])];
      else console.log(`[corpus]     (volatile target — not recorded in ${REFERENCE_FRAME_ROOTS})`);
    }
    if (has("apply")) saveFrameRoots(rootsDoc);
    process.exit(failed ? 1 : 0);
  }

  // default: --verify
  const report = corpusReport(extractions, opts);
  for (const c of report.clips)
    console.log(
      `[corpus] ${c.clipId} ${c.state.padEnd(12)} ${c.found}/${c.expected} ${c.root ?? ""}`,
    );
  console.log(
    `[corpus] ${report.counts.total} clip(s): present=${report.counts.present} volatile=${report.counts.volatile} partial=${report.counts.partial} regenerable=${report.counts.regenerable} unresolvable=${report.counts.unresolvable}`,
  );

  // THE BYTE WITNESS. Everything above this line is a filename count; this is the only part that
  // opens the frames. Recorded digests are carried forward across runs — the clips block below is
  // rewritten wholesale each time, and a witness that a routine re-verify erased would be no witness.
  const previousDigests = Object.fromEntries(
    Object.entries(rootsDoc.clips ?? {})
      .filter(([, v]) => Array.isArray(v?.frameDigests?.frames))
      .map(([k, v]) => [k, v.frameDigests]),
  );
  const digests = corpusDigestReport(report, extractions, { previous: previousDigests });
  for (const c of digests.clips)
    console.log(
      `[corpus] ${c.clipId} bytes ${c.verdict.state.padEnd(10)} ${c.verdict.state === "unrecorded" ? `${c.observed.frames.length} frame(s) hashable, none recorded` : c.verdict.reason}`,
    );
  if (has("record-digests"))
    for (const c of digests.clips) {
      if (!c.observed.frames.length) continue;
      previousDigests[c.clipId] = { ...c.observed, recordedAt: new Date().toISOString() };
      console.log(
        `[corpus] [V] recorded ${c.observed.frames.length} sha256 frame witness(es) for ${c.clipId}`,
      );
    }
  // PRUNE FIRST. A root index is only worth having if it is true, so every remembered root that has
  // become volatile (or was recorded before this rule existed) is dropped rather than carried.
  for (const [k, v] of Object.entries(rootsDoc.roots ?? {})) {
    const durable = (v ?? []).filter((r) => !isVolatileRoot(r));
    if (durable.length) rootsDoc.roots[k] = durable;
    else delete rootsDoc.roots[k];
  }
  rootsDoc.verifiedAt = new Date().toISOString();
  rootsDoc.clips = Object.fromEntries(
    report.clips.map((c) => [
      c.clipId,
      {
        state: c.state,
        found: c.found,
        expected: c.expected,
        root: c.root,
        rootVolatile: c.root ? isVolatileRoot(c.root) : null,
        sourceVolatile: c.sourceVolatile,
        // The RESTORE CONTRACT, persisted: this is the part that has to outlive the pixels.
        source: extractions[c.extraction]?.sourceVideo ?? null,
        sourceSha256: extractions[c.extraction]?.sourceSha256 ?? null,
        namingPattern: extractions[c.extraction]?.namingPattern ?? null,
        // The byte witness outlives the pixels ON PURPOSE: when a volatile sweep dies, the digests
        // are what lets a regenerated one be checked against the frames the ledger was built on.
        frameDigests: previousDigests[c.clipId] ?? null,
      },
    ]),
  );
  // Only DURABLE roots are remembered. Registering a scratchpad would make the index itself the
  // thing that goes stale, which is the failure it exists to prevent.
  for (const c of report.clips)
    for (const r of c.durableRoots ?? [])
      rootsDoc.roots[c.clipId] = [...new Set([...(rootsDoc.roots[c.clipId] ?? []), r])];
  saveFrameRoots(rootsDoc);

  // A BYTE MISMATCH IS ALWAYS FATAL, however healthy the filename count looks — it is the one
  // finding this module can make that a directory listing cannot.
  if (digests.problems.length) {
    console.error(`[corpus] [X] ${digests.problems.length} clip(s) FAIL the byte witness:`);
    for (const p of digests.problems) console.error(`  - ${p}`);
  }
  // An unwitnessed clip is reported, never counted as verified. It only FAILS under
  // `--require-digests`, because turning "nobody has hashed this yet" into a hard error on day one
  // would just train people to pass the flag that turns the check off.
  if (digests.unrecorded.length && !has("record-digests")) {
    const line = `${digests.unrecorded.length} clip(s) have no recorded byte witness (${digests.unrecorded.join(", ")}) — resolvable is not the same as unchanged; record with \`--verify --record-digests\``;
    if (has("require-digests")) console.error(`[corpus] [X] ${line}`);
    else console.log(`[corpus]     ${line}`);
  }
  if (report.problems.length) {
    console.error(`[corpus] [X] ${report.problems.length} clip(s) do not resolve:`);
    for (const p of report.problems) console.error(`  - ${p}`);
  }
  const failed =
    report.problems.length ||
    digests.problems.length ||
    (has("require-digests") && digests.unrecorded.length);
  if (failed) process.exit(EXIT.fail);
  // ZERO CLIPS IS NOT A PASS. `problems` filters clips whose state is not "present", so on a
  // project with nothing registered that filter runs over an empty array, comes back empty, and
  // every clause above is falsy. The old verdict line then read "[V] every clip's canonical sweep
  // resolves, and 0 of 0 match their recorded byte witness" and exited 0 — a ratio that is 1 by
  // construction and cannot fail, printed as a clean bill of health by the very tool built to
  // refuse that shape.
  //
  // The denominator is on the verdict line for the same reason: a count that is not the count the
  // verdict is about is worse than no count. Exit 2 (unverifiable), matching conformance-run.mjs's
  // EXIT — and note exit 1 on a VOLATILE registered clip is untouched below, because that is a
  // real finding about a real clip and must keep failing.
  if (report.counts.total === 0) {
    console.error(
      "[corpus] [?] UNVERIFIABLE — 0 clip(s) are registered, so nothing was checked. `0 of 0` cannot fail and is not a pass.",
    );
    console.error(
      "[corpus]     Register the corpus first: `scope-state-cli.mjs add-reference-clip`, then re-run --verify.",
    );
    process.exit(EXIT.unverifiable);
  }
  console.log(
    `[corpus] [V] ${report.counts.total} of ${report.counts.total} registered clip(s) resolve, and ${digests.clips.filter((c) => c.verdict.state === "match").length} of ${digests.clips.length} match their recorded byte witness`,
  );
  process.exit(EXIT.pass);
}
