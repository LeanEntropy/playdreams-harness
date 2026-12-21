// duration-evidence — a duration claim may only be satisfied by an OBSERVED interval.
//
// THE DEFECT THIS CLOSES. Gate 1 compared a trace's claimed duration against whatever number the
// build's conformance driver returned for that field, and every shipping driver returned the
// build's own CONFIGURED constant:
//
//     "anim.scoreCountUp": cfg.score_countup_duration,   # 0.2276 — copied from the trace
//     "_durationEvidence": "declared-config"
//
// So the row read `expected 0.2276 / actual 0.2276 / PASS`, and what it actually proved was that an
// implementer had faithfully typed the trace's number into a config file. The I4 agent named it
// itself: "every timing row in Gate 1 is currently a provenance check dressed as a measurement."
// A config echo cannot fail — including when the real choreography wraps extra beats around the
// configured tween, which is exactly the FEEL-004 blind spot the calibration report documents.
//
// THE RULE. A duration observation is admissible only when it carries the SHAPE of a measurement:
// a named clock, two endpoints on that clock, a frame span between them, and a value that IS the
// interval those endpoints delimit. A declared constant has none of that and cannot acquire it
// without actually running a clock across real frames. Everything else is `untestable` — which
// counts against coverage and BLOCKS a load-bearing claim, and is never a pass.
//
// HONEST SCOPE, stated the same way the probe channel and the placeholder ledger state theirs: this
// is a shape check, not an attestation. A driver determined to lie can synthesise endpoints. What
// it buys is that the CHEAP lie — echoing a constant, which is what every driver did by default —
// is no longer expressible, and that a build which genuinely cannot observe a claim must say so.

// A measured interval must span at least two sampled frames. One frame is a single sample, and a
// single sample is a reading, not an elapsed time: the difference between two clock reads inside one
// frame measures the driver's own call overhead, not the animation.
export const MIN_OBSERVED_FRAMES = 2;

// The value must BE the interval its endpoints delimit, to 0.1 ms. Far below any perceptible
// animation difference (the tolerance model's smallest term is ~1.5 capture frames), so this can
// only catch a value that was not derived from the endpoints at all.
export const ENDPOINT_EPS_S = 1e-4;

export const OBSERVED = "observed";

export const EVIDENCE_REFUSALS = [
  "declared-not-observed",
  "observed-without-clock",
  "observed-without-endpoints",
  "observed-without-samples",
  "observed-endpoints-inconsistent",
];

const finite = (v) => Number.isFinite(v);
const finiteNonNegative = (v) => Number.isFinite(v) && v >= 0;
const refuse = (code, detail) => ({ ok: false, code, detail });

// `raw` is whatever the build exposed for the duration field: a bare number (the old declared-config
// shape), or an observation object. `scenarioEvidence` is the scenario-level `_durationEvidence`
// label, honoured only as a DEFAULT for a bare number — it can never upgrade one, because a bare
// number carries no endpoints to check.
export function readDurationEvidence(raw, { scenarioEvidence = null } = {}) {
  if (raw === undefined || raw === null)
    return refuse("declared-not-observed", "the run exposes no value for this duration");
  if (typeof raw !== "object" || Array.isArray(raw)) {
    const label = scenarioEvidence ? `"${scenarioEvidence}"` : "an unlabelled constant";
    return refuse(
      "declared-not-observed",
      `the build reported ${label} for this duration — a bare value carries no measurement, so ` +
        "comparing it to the trace proves only that the number was copied across. An observed " +
        "interval (startS, endS, frames, source) is the only thing that can satisfy a duration claim",
    );
  }
  const valueS = Number(raw.valueS);
  const evidence = raw.evidence ?? scenarioEvidence ?? null;
  if (evidence !== OBSERVED)
    return refuse(
      "declared-not-observed",
      `this duration is evidence:"${evidence ?? "none"}", not "${OBSERVED}" — a declared value is ` +
        "not a measurement and can never satisfy a duration claim",
    );
  const source = typeof raw.source === "string" ? raw.source.trim() : "";
  if (!source)
    return refuse(
      "observed-without-clock",
      'claims to be observed but names no clock (`source`) — "observed" is not a word a driver may assert about itself',
    );
  const startS = Number(raw.startS);
  const endS = Number(raw.endS);
  if (!finiteNonNegative(startS) || !finiteNonNegative(endS) || !(endS > startS))
    return refuse(
      "observed-without-endpoints",
      `claims to be observed on "${source}" but carries no usable interval (startS=${raw.startS}, endS=${raw.endS}) — an observation is two edges on a clock, not a number with a label`,
    );
  const frames = Number(raw.frames);
  if (!Number.isInteger(frames) || frames < MIN_OBSERVED_FRAMES)
    return refuse(
      "observed-without-samples",
      `claims to be observed on "${source}" but spans ${raw.frames ?? "no"} sampled frame(s) — a duration measured within a single sample is a clock read, not an elapsed time (need >= ${MIN_OBSERVED_FRAMES})`,
    );
  // A malformed VALUE is deliberately passed through: "the build exposed NaN" is a failure of the
  // build, decided by the comparator's malformed-evidence branch, not a provenance refusal here.
  if (!finite(valueS)) return { ok: true, valueS, evidence, startS, endS, frames, source };
  if (Math.abs(endS - startS - valueS) > ENDPOINT_EPS_S)
    return refuse(
      "observed-endpoints-inconsistent",
      `reports ${(valueS * 1000).toFixed(1)} ms but its own endpoints span ${((endS - startS) * 1000).toFixed(1)} ms on "${source}" — the value was not derived from the measurement it claims`,
    );
  return { ok: true, valueS, evidence, startS, endS, frames, source };
}

// The observation shape the comparator hands us may be the raw driver field (`raw`), or an already
// well-formed observation object passed in directly by a caller/test. Stated once, here, so the
// adapter and the comparator cannot disagree about which one they are reading.
export function evidenceSourceOf(observed) {
  if (observed && typeof observed === "object" && !Array.isArray(observed) && "raw" in observed)
    return { raw: observed.raw, scenarioEvidence: observed.scenarioEvidence ?? null };
  return { raw: observed, scenarioEvidence: null };
}
