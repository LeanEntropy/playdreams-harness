// The CLIP CORPUS half of the reference-intake ledger.
//
// WHY IT EXISTS. `referenceIntake` held ONE `video` string. This project ingested SEVEN clips and
// used all seven successfully — `.playdreams/var/reference/extractions.json` carries seven stamped
// extractions with fps, resolution, frame counts and the exact `ffmpegArgv` that produced them, and
// `measurements.json` cites all seven (clip-01 59, clip-02 50, clip-03 1, clip-04 162, clip-05 23,
// clip-06 12, clip-07 14 records). The WORK was multi-clip; only the AUTHORITATIVE LEDGER was not.
// So the ledger could not answer "what footage is this project built from?" — the single most basic
// question about a reference-lane project — while reading as fully specified.
//
// THE DESIGN IS PROMOTED, NOT INVENTED. `extractions.json` already proved out a clip registry with
// stable ids and a content hash per source; this module makes the ledger REFERENCE that shape rather
// than introduce a second, parallel one. `clipFromExtractionManifest` is the one-way adapter, and it
// is pure: the ledger stores the identity and the verdict, never a copy of the frame list.
//
// BACK-COMPAT IS A HARD REQUIREMENT, NOT A COURTESY. A single-video project (the 2D mahjong lane)
// must keep validating untouched. Two mechanisms carry that:
//   - `referenceClips()` SYNTHESIZES a one-clip view from a legacy `video` string, so a reader of
//     the old shape never silently sees nothing;
//   - `addReferenceClip()` back-fills `video` from the first clip, so a reader of the NEW shape that
//     only knows `video` still finds a source path.
// Neither direction is allowed to be the lossy one.
import { GateError } from "./scope-state.mjs";

// `clip-01`, `clip-1`, `intro-clip`. Kebab, lower case, no whitespace — the same discipline the span
// registry applies to a span id, for the same reason: an id that needs quoting is an id that gets
// mistyped, and a clip id is what every frame filename and every citation is qualified BY.
export const CLIP_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

const named = (v) => typeof v === "string" && v.trim() !== "";
const positive = (n) => typeof n === "number" && Number.isFinite(n) && n > 0;

/**
 * A clip's INTEGRITY WITNESS — what makes a swapped source file detectable rather than silently
 * trusted. A sha256 is the strong form; size+mtime is the weak form for a source too large or too
 * remote to hash. Nothing is the refused form: without a witness the ledger records a PATH, and a
 * path is a promise about a filesystem, not a claim about content.
 */
export function integrityWitness(clip) {
  if (named(clip?.sha256)) return { kind: "sha256", value: clip.sha256 };
  if (positive(clip?.bytes) && positive(clip?.mtimeMs))
    return { kind: "size+mtime", value: `${clip.bytes}@${clip.mtimeMs}` };
  return null;
}

/** Normalize a clip record for the ledger. Throws GateError with the reason; never silently drops. */
export function normalizeClip(clip = {}, now = () => new Date().toISOString()) {
  const id = named(clip.id) ? clip.id.trim() : "";
  if (!CLIP_ID_RE.test(id))
    throw new GateError(
      `reference clip id ${JSON.stringify(clip.id ?? null)} must be a lower-case kebab name (e.g. "clip-01") — every frame file and every four-part citation is qualified by this id, so it has to be typeable and stable`,
    );
  if (!named(clip.source))
    throw new GateError(
      `reference clip "${id}" must name its \`source\` — the video file the extraction was taken from. A clip with no source cannot be re-extracted, and re-extraction is the whole persistence story for the frames.`,
    );
  if (!integrityWitness(clip))
    throw new GateError(
      `reference clip "${id}" must carry an integrity witness — \`sha256\`, or \`bytes\` + \`mtimeMs\`. Without one the ledger records a PATH, and a swapped or re-encoded file at that path keeps reading as the footage every measurement was taken from.`,
    );
  const spans = Array.isArray(clip.spans) ? [...new Set(clip.spans.filter(named))] : [];
  const out = {
    id,
    source: clip.source,
    sha256: named(clip.sha256) ? clip.sha256 : null,
    bytes: positive(clip.bytes) ? clip.bytes : null,
    mtimeMs: positive(clip.mtimeMs) ? clip.mtimeMs : null,
    extraction: named(clip.extraction) ? clip.extraction : null,
    fps: positive(clip.fps) ? clip.fps : null,
    width: positive(clip.width) ? clip.width : null,
    height: positive(clip.height) ? clip.height : null,
    frameCount: positive(clip.frameCount) ? clip.frameCount : null,
    analysis: named(clip.analysis) ? clip.analysis : null,
    spans,
    addedAt: named(clip.addedAt) ? clip.addedAt : now(),
  };
  return out;
}

/**
 * The clip corpus, ALWAYS as a list.
 *
 * The legacy synthesis is the load-bearing line: a ledger written before `clips` existed holds one
 * `video` and an (often empty) flat `spans` array, and every consumer of this function must see that
 * project as a one-clip corpus rather than as no corpus at all. `derivedFromLegacyVideo` marks the
 * synthesis so a caller that needs to know the difference can ask, and one that does not, does not.
 */
export function referenceClips(s) {
  const r = s?.referenceIntake;
  if (!r) return [];
  const clips = Array.isArray(r.clips) ? r.clips : [];
  if (clips.length) return clips;
  if (!named(r.video)) return [];
  return [
    {
      id: "clip-01",
      source: r.video,
      sha256: null,
      bytes: null,
      mtimeMs: null,
      extraction: null,
      fps: null,
      width: null,
      height: null,
      frameCount: null,
      analysis: null,
      spans: Array.isArray(r.spans) ? [...r.spans] : [],
      addedAt: r.decidedAt ?? null,
      derivedFromLegacyVideo: true,
    },
  ];
}

export function referenceClip(s, id) {
  return referenceClips(s).find((c) => c.id === id) ?? null;
}

/** Every span id any clip carries, plus the flat legacy list — deduped, order-stable. */
export function referenceClipSpans(s) {
  const out = [];
  for (const id of s?.referenceIntake?.spans ?? [])
    if (named(id) && !out.includes(id)) out.push(id);
  for (const c of referenceClips(s))
    for (const id of c.spans ?? []) if (named(id) && !out.includes(id)) out.push(id);
  return out;
}

// The flat `spans` array is kept as the UNION of every clip's spans. It is not duplication for its
// own sake: `stampReferenceIntake` gates `validated` on it, `referenceIntakeLine` prints it, and a
// pre-clips reader still finds the span set where it has always been.
function syncUnion(intake) {
  const union = [];
  for (const id of intake.spans ?? []) if (named(id) && !union.includes(id)) union.push(id);
  for (const c of intake.clips ?? [])
    for (const id of c.spans ?? []) if (named(id) && !union.includes(id)) union.push(id);
  intake.spans = union;
}

/** Add (or replace by id) one clip. Pure: returns the next state. */
export function addReferenceClip(s, clip, now = () => new Date().toISOString()) {
  const rec = normalizeClip(clip, now);
  const ts = now();
  const next = structuredClone(s);
  next.referenceIntake ??= { status: "in-progress", spans: [], clips: [] };
  const intake = next.referenceIntake;
  intake.clips = Array.isArray(intake.clips) ? intake.clips : [];
  const at = intake.clips.findIndex((c) => c.id === rec.id);
  // A replace must not silently drop spans the operator stamped earlier and did not re-supply.
  if (at >= 0) rec.spans = rec.spans.length ? rec.spans : (intake.clips[at].spans ?? []);
  if (at >= 0) intake.clips[at] = rec;
  else intake.clips.push(rec);
  // Back-fill the legacy field so a pre-clips reader is never handed null where it expects a path.
  if (!named(intake.video)) intake.video = rec.source;
  syncUnion(intake);
  next.updatedAt = ts;
  return next;
}

/** Stamp the USER-VALIDATED span ids for one clip. */
export function stampReferenceClipSpans(s, clipId, spanIds, now = () => new Date().toISOString()) {
  const next = structuredClone(s);
  const intake = next.referenceIntake;
  const clips = Array.isArray(intake?.clips) ? intake.clips : [];
  const at = clips.findIndex((c) => c.id === clipId);
  if (at < 0)
    throw new GateError(
      `no reference clip "${clipId}" in the ledger — add the clip before stamping its spans (a span set for a clip the corpus does not contain is a citation to nothing)`,
    );
  const ids = [...new Set((Array.isArray(spanIds) ? spanIds : []).filter(named))];
  if (!ids.length)
    throw new GateError(
      `clip "${clipId}": an empty span set is a refusal, not a stamp — per-span validation is the contract, and stamping nothing records that the question was skipped as though it were answered`,
    );
  clips[at] = { ...clips[at], spans: ids };
  syncUnion(intake);
  next.updatedAt = now();
  return next;
}

/** Pure adapter: one `extractions.json` manifest -> one ledger clip record. */
export function clipFromExtractionManifest(m = {}) {
  return {
    id: m.clipId,
    source: m.sourceVideo,
    sha256: m.sourceSha256 ?? null,
    extraction: m.extraction ?? null,
    fps: m.fpsExtraction ?? null,
    width: m.width ?? null,
    height: m.height ?? null,
    frameCount: m.frameCount ?? null,
  };
}

/**
 * Fold an entire `extractions.json` into the ledger. Deterministic order (by clip id) so the
 * migration is byte-repeatable, and idempotent: re-running replaces each clip in place.
 */
export function migrateReferenceClips(s, extractions = {}, now = () => new Date().toISOString()) {
  const manifests = Object.values(extractions ?? {}).filter((m) => named(m?.clipId));
  manifests.sort((a, b) => String(a.clipId).localeCompare(String(b.clipId)));
  let next = s;
  for (const m of manifests) next = addReferenceClip(next, clipFromExtractionManifest(m), now);
  return next;
}

/**
 * THE COVERAGE CHECK — "can this ledger answer what footage the project is built from?".
 *
 * Run against the real extraction registry. Every problem is a way the AUTHORITATIVE record
 * under-describes work that was actually done, which is the exact defect this module exists against:
 * the corpus was correct in `extractions.json` and absent from the ledger for the life of the project.
 */
export function referenceCorpusProblems(s, extractions = {}) {
  const p = [];
  const intake = s?.referenceIntake;
  // Not a reference-started project — nothing to under-describe. Recorded clips or a recorded video
  // override the `none` status: footage in the ledger IS the evidence this route was used.
  if (!intake) return p;
  if (intake.status === "none" && !(intake.clips ?? []).length && !named(intake.video)) return p;

  const clips = referenceClips(s);
  // `seen` is the coverage set and it counts REAL clips only. The legacy synthesis is a reading
  // convenience, not a record: letting a synthesized `clip-01` satisfy clip-01's coverage is how the
  // seven-clip ledger would have reported six problems instead of seven and looked almost fine.
  const seen = new Set(
    (Array.isArray(intake.clips) ? intake.clips : []).map((c) => c?.id).filter(named),
  );
  const dupes = new Set();
  for (const c of clips) {
    if (dupes.has(c.id))
      p.push(
        `duplicate clip id "${c.id}" in the ledger — an id that resolves to two clips makes every citation qualified by it ambiguous while reading as exact`,
      );
    dupes.add(c.id);
    if (c.derivedFromLegacyVideo) continue; // reported once, below, as the legacy shape
    if (!integrityWitness(c))
      p.push(
        `clip "${c.id}" carries no integrity witness (sha256, or bytes+mtimeMs) — a swapped source at the same path would keep reading as the footage the measurements were taken from`,
      );
  }

  const registered = Object.values(extractions ?? {}).filter((m) => named(m?.clipId));
  const byClip = new Map();
  for (const m of registered) byClip.set(m.clipId, m);

  for (const clipId of byClip.keys())
    if (!seen.has(clipId))
      p.push(
        `clip "${clipId}" has a stamped extraction (${byClip.get(clipId).extraction}) but does NOT appear in the gate ledger — the ledger cannot answer "what footage is this project built from?" for a clip the project measurably used`,
      );

  for (const c of clips) {
    if (c.derivedFromLegacyVideo) continue;
    if (named(c.extraction) && !Object.hasOwn(extractions ?? {}, c.extraction))
      p.push(
        `clip "${c.id}" cites extraction "${c.extraction}", which is not in the extraction registry — the ledger points at a frame set nothing produced`,
      );
  }

  if (clips.length === 1 && clips[0].derivedFromLegacyVideo && byClip.size > 1)
    p.push(
      `the ledger holds ONE \`video\` string for a ${byClip.size}-clip corpus — the single most basic question about a reference-lane project ("what footage is this built from?") has no answer in the authoritative record. Run \`scope-state.mjs migrate-reference-clips\`.`,
    );

  return p;
}
