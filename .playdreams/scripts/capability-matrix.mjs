#!/usr/bin/env node
// capability-matrix — the intake honesty ledger (plan v2 §8, I1). It does NOT
// build any of these dimensions. It records WHAT IS KNOWN about each one and
// turns "we don't know" from a caveat somebody may forget into a computed,
// blocking fact.
//
// The rule that makes it bite: a LOAD-BEARING dimension that resolves to
// `unknown` BLOCKS — the intake cannot be stamped and nobody may state that the
// design is complete. Non-load-bearing unknowns are counted and carried; they are
// the honest reason a footage-derived design is never "a finished game".
//
// Fail-closed by construction: a state that claims evidence (`observed`,
// `researched`, `user-specified`) but carries none is DEMOTED to `unknown`. An
// unlabelled claim is not a weak claim, it is no claim.
//
// EVERY UNKNOWN CARRIES ITS REMEDY (footage-clip-catalogue.mjs). A gap report that
// only names gaps is a complaint; one that names what would close each gap is a
// shopping list. The remedy is a deterministic lookup, not a sentence a model has to
// remember to add.
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { BY_ID, DIMENSION_IDS, DIMENSIONAL_IDS, DIMENSIONS } from "./capability-matrix-table.mjs";
import { is3d, remedyFor } from "./footage-clip-catalogue.mjs";
import { CAPABILITY_MATRIX, readJsonSafe } from "./paths.mjs";
import { ID_IN_TEXT, ID_RE } from "./reference-measurements.mjs";

// The dimension table lives in its own module (300-line cap); re-exported so importers/tests of
// capability-matrix.mjs are unchanged.
export { DIMENSION_IDS, DIMENSIONAL_IDS, DIMENSIONS } from "./capability-matrix-table.mjs";

export const SCHEMA_VERSION = 1;
export const STATES = [
  "observed",
  "researched",
  "user-specified",
  "defaulted",
  "unsupported",
  "unknown",
];
// States that assert somebody actually learned something — each needs evidence.
export const EVIDENCE_STATES = new Set(["observed", "researched", "user-specified"]);

// What KIND of thing each state is. Derived, never authored per entry, so nothing
// downstream can read a declaration as a measurement.
const VERIFICATION = {
  observed: "measured-from-footage",
  researched: "third-party-source",
  "user-specified": "declared-by-user",
  defaulted: "stated-default",
  unsupported: "out-of-scope-by-decision",
  unknown: null,
};

export class CapabilityError extends Error {}

// OBSERVED SPLITS (insights A22): footage COVERING a dimension is not its values MEASURED. An
// `observed` entry is measured-from-footage only with a linked reference-measurements record id
// (`measurement: "M-012"` / `measurements: [...]`, or an M-### cited in its evidence — the form a
// matrix written before this split carries). Without one it reads covered-in-footage: still
// evidence (it never blocks, so no validated intake is retro-blocked), but counted apart and it
// forbids a completeness claim. The id's FORMAT is checked here; its existence is the ledger's.
export function measurementIds(e) {
  const listed = [e?.measurement, ...(Array.isArray(e?.measurements) ? e.measurements : [])];
  const ids = listed.filter((id) => typeof id === "string" && ID_RE.test(id));
  for (const id of String(e?.evidence ?? "").match(ID_IN_TEXT) ?? []) ids.push(id);
  return [...new Set(ids)];
}

// Stamp the state's kind, and — for anything still unknown — the line that would
// resolve it. An unknown without a remedy is the passive report this lane replaced.
function withRemedy(entry, ctx = {}) {
  entry.verification =
    entry.state === "observed" && !measurementIds(entry).length
      ? "covered-in-footage"
      : (VERIFICATION[entry.state] ?? null);
  if (entry.state === "unknown") {
    const r = remedyFor(entry.id, ctx);
    entry.remedy = r.text;
    entry.remedyKind = r.kind;
    entry.remedyClips = r.clips;
  }
  return entry;
}

// The ANSWERS to the two asked questions, read off the observations themselves — so a
// matrix built from a file cannot disagree with itself about what it was told. An
// answer with no evidence sets nothing: it has already been demoted to `unknown`, and
// the dimension's own load-bearing unknown does the blocking.
const ASKED_KEYS = DIMENSIONS.filter((d) => d.branchKey);
const asBool = (v) =>
  v === true || v === "true" || v === "yes"
    ? true
    : v === false || v === "false" || v === "no"
      ? false
      : null;

export function contextFrom(observations = {}) {
  const ctx = {};
  for (const d of ASKED_KEYS) {
    const obs = observations[d.id];
    if (!obs || obs.value === undefined || obs.value === null) continue;
    if (!EVIDENCE_STATES.has(obs.state)) continue; // defaulted/unsupported/unknown set nothing
    if (!obs.evidence) continue; // demoted — no claim
    ctx[d.branchKey] =
      d.branchKey === "dimension"
        ? String(obs.value).toLowerCase()
        : (asBool(obs.value) ?? obs.value);
  }
  return ctx;
}

// Which rows this route actually emits. A `non-2d` row is emitted when the recorded context says
// the reference is non-2D, or when somebody has already filed an observation against it — filing
// one is itself the assertion that the row is relevant, and DROPPING a recorded observation
// because the context field was never stamped is exactly the silent data loss this table exists
// against.
export function applicableDimensions(ctx = {}, observations = {}) {
  return DIMENSIONS.filter(
    (d) => d.appliesWhen !== "non-2d" || is3d(ctx.dimension) || observations[d.id] !== undefined,
  );
}

// Build the matrix from a sparse observation map:
//   { "<dimension id>": { state, evidence?, note? }, ... }
// Anything absent resolves to `unknown`. An unknown dimension id is an ERROR —
// a typo must never quietly record a claim against nothing.
export function buildMatrix(observations = {}, { now = () => new Date().toISOString() } = {}) {
  for (const id of Object.keys(observations))
    if (!BY_ID.has(id))
      throw new CapabilityError(
        `unknown capability dimension "${id}" (known: ${DIMENSION_IDS.join(", ")})`,
      );
  const ctx = contextFrom(observations);
  const dimensions = applicableDimensions(ctx, observations).map((d) => {
    const obs = observations[d.id] ?? {};
    const entry = {
      id: d.id,
      label: d.label,
      loadBearing: d.loadBearing,
      expected: d.expected,
      state: "unknown",
      evidence: null,
      note: obs.note ?? null,
    };
    if (d.loadBearingAt) entry.loadBearingAt = d.loadBearingAt;
    if (d.seam) entry.seam = true;
    if (d.declaration) entry.declaration = true;
    if (d.appliesWhen) entry.appliesWhen = d.appliesWhen;
    if (d.branchKey) entry.branchKey = d.branchKey;
    if (obs.state === undefined) return withRemedy(entry, ctx);
    if (!STATES.includes(obs.state))
      throw new CapabilityError(
        `${d.id}: unknown state "${obs.state}" (allowed: ${STATES.join(", ")})`,
      );
    if (EVIDENCE_STATES.has(obs.state) && !obs.evidence) {
      entry.demotedFrom = obs.state;
      entry.note = `${obs.state} claimed with no evidence — demoted to unknown (an unlabelled claim is no claim)`;
      return withRemedy(entry, ctx);
    }
    // A closed-vocabulary dimension refuses a value outside its list (a posture typed "sorta").
    if (d.values && obs.value !== undefined && !d.values.includes(obs.value))
      throw new CapabilityError(
        `${d.id}: ${JSON.stringify(obs.value)} not one of ${d.values.join(" | ")}`,
      );
    entry.state = obs.state;
    entry.evidence = obs.evidence ?? null;
    if (obs.value !== undefined) entry.value = obs.value;
    if (obs.state === "observed") entry.measurements = measurementIds(obs);
    return withRemedy(entry, ctx);
  });
  return { schemaVersion: SCHEMA_VERSION, generatedAt: now(), context: ctx, dimensions };
}

// The verdict. `blocking` is what stops the intake; `carried` is what the intake
// may proceed with while still being forbidden from claiming completeness.
export function evaluateMatrix(matrix) {
  const dims = matrix?.dimensions ?? [];
  if (!dims.length)
    return {
      ok: false,
      blocking: ["no capability matrix — intake has recorded nothing"],
      carried: [],
      remedies: [],
      counts: {},
      completeness: "blocked",
      mayClaimComplete: false,
    };
  const ctx = matrix?.context ?? {};
  const blocking = [];
  const carried = [];
  const remedies = [];
  const counts = Object.fromEntries(STATES.map((s) => [s, 0]));
  counts.observedUnmeasured = 0;
  for (const d of dims) {
    counts[d.state] = (counts[d.state] ?? 0) + 1;
    if (d.state === "observed" && !measurementIds(d).length) {
      counts.observedUnmeasured++;
      carried.push(
        `${d.id}: observed (coverage only) — no reference-measurements record id; its values are unmeasured`,
      );
    }
    const fix = d.state === "unknown" ? (d.remedy ?? remedyFor(d.id, ctx).text) : null;
    if (fix)
      remedies.push({
        dimension: d.id,
        loadBearing: d.loadBearing === true,
        kind: d.remedyKind ?? remedyFor(d.id, ctx).kind,
        clips: d.remedyClips ?? remedyFor(d.id, ctx).clips,
        remedy: fix,
      });
    if (!d.loadBearing) {
      if (d.state === "unknown" || d.state === "unsupported")
        carried.push(`${d.id}: ${d.state}${fix ? ` — ${fix}` : ""}`);
      continue;
    }
    if (d.state === "unknown")
      blocking.push(
        `${d.id} (${d.label}) is load-bearing and unknown${d.demotedFrom ? ` — ${d.demotedFrom} was claimed without evidence` : ""}${fix ? ` — remedy: ${fix}` : ""}`,
      );
    else if (d.state === "unsupported")
      blocking.push(`${d.id} (${d.label}) is load-bearing and cannot be marked unsupported`);
    else if (d.state === "defaulted")
      blocking.push(
        `${d.id} (${d.label}) is load-bearing and only defaulted — a stated default is not evidence`,
      );
  }
  const unknowns = counts.unknown + counts.unsupported + counts.observedUnmeasured;
  return {
    ok: blocking.length === 0,
    blocking,
    carried,
    remedies,
    counts,
    completeness: blocking.length ? "blocked" : unknowns ? "incomplete" : "complete",
    mayClaimComplete: blocking.length === 0 && unknowns === 0,
  };
}

// Hard assertion for callers that must not proceed (the scope-state stamp).
export function assertNoBlocking(matrix) {
  const v = evaluateMatrix(matrix);
  if (!v.ok)
    throw new CapabilityError(
      `capability matrix blocks the intake:\n  - ${v.blocking.join("\n  - ")}`,
    );
  return v;
}

// Load + evaluate an on-disk matrix. Absent is BLOCKED, never "fine".
export function evaluateMatrixFile(path = CAPABILITY_MATRIX) {
  const m = readJsonSafe(path, null);
  if (!m)
    return {
      ok: false,
      blocking: [`no capability matrix at ${path}`],
      carried: [],
      remedies: [],
      counts: {},
      completeness: "blocked",
      mayClaimComplete: false,
      path,
    };
  return { ...evaluateMatrix(m), path };
}

// CLI: the argv driver lives in capability-matrix-cli.mjs (flags and write guards there).
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  import("./capability-matrix-cli.mjs").then((m) => m.runCli(process.argv.slice(2)));
