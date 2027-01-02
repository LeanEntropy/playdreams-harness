// footage-refusals — the gates the reference-footage intake refuses through
// (plan v2 I1: "refusals are the point"). Split out of footage-camera.mjs, which
// answers "what regime is this span"; these answer "may we act on it".
//
// All four are PURE predicates over an already-computed classification, and all
// four fail CLOSED: no classification, no registration, an unmeasured quality
// metric and an unvalidated span set are each a refusal, never a default pass.
//
// THEY ARE NOT THE BOUNDARY — footage-intake.mjs IS. A predicate a caller may
// choose to consult is not a gate (adversarial review 2026-08-03, finding #6:
// "it proves the predicate's answer, not that all operational paths must consult
// it"). Every one of these is now called from the intake state machine, which
// owns stage progression, issues the validated-span token, and refuses every
// operational entry point without it. Import these directly only to ASK; never
// to authorize.
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";

// Only a genuinely still span skips registration. `shakeOnly` explicitly does
// NOT: a shake has zero net drift, which is exactly what makes it look safe and
// exactly why an unregistered plate built from it ghosts.
export function requiresRegistration(classification) {
  return !(classification?.regime === "static" && !classification?.shakeOnly);
}

// The gate every plate-class operation (background plate, temporal median,
// palette extraction, mask stability) must pass first.
export function plateOperationDecision(classification, { registered = false } = {}) {
  if (!classification) return { allowed: false, reason: "no camera classification for this span" };
  if (!requiresRegistration(classification))
    return { allowed: true, reason: "static span — no registration needed" };
  if (registered)
    return { allowed: true, reason: `registration ran for a ${classification.regime} span` };
  return {
    allowed: false,
    reason: `${classification.regime}${classification.shakeOnly ? " (shake-only)" : ""} span refuses plate-class work until registration has run`,
  };
}

// Post-registration output quality. A metric that was NOT measured fails closed —
// "not measured" is not "fine".
export const QUALITY_THRESHOLDS = {
  plateSharpness: { min: 0.35 },
  ghosting: { max: 0.25 },
  maskStability: { min: 0.7 },
  inlierRatio: { min: 0.6 },
  temporalConsistency: { min: 0.7 },
};

export function spanQualityGate(metrics = {}, thresholds = QUALITY_THRESHOLDS) {
  const reasons = [];
  for (const [name, t] of Object.entries(thresholds)) {
    const v = metrics[name];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      reasons.push(
        `${name}: not measured — span dropped (a missing quality metric is never a pass)`,
      );
      continue;
    }
    if (t.min != null && v < t.min) reasons.push(`${name}: ${v} below the ${t.min} floor`);
    if (t.max != null && v > t.max) reasons.push(`${name}: ${v} above the ${t.max} ceiling`);
  }
  return { ok: reasons.length === 0, dropped: reasons.length > 0, reasons };
}

// The clip-level refusal: mixed or partially-static footage may only be used
// through a span set the USER validated. A single wholly-static clip is the one
// case that needs no selection — everything else does.
export function spanSetDecision({ spans = [], classifications = {}, selectedIds = null } = {}) {
  const regimes = [...new Set(spans.map((s) => classifications[s.id]?.regime ?? "unknown"))];
  const homogeneousStatic = regimes.length === 1 && regimes[0] === "static";
  const anyAmbiguous = spans.some((s) => s.ambiguous);
  const selectionRequired = !homogeneousStatic || anyAmbiguous || spans.length > 1;
  const chosen = (selectedIds ?? []).filter((id) => spans.some((s) => s.id === id));
  if (selectionRequired && chosen.length === 0)
    return {
      ok: false,
      selectionRequired,
      regimes,
      refusal: "mixed-or-ambiguous-footage-requires-user-validated-spans",
      reason: `this clip carries ${regimes.length} camera regime(s) (${regimes.join(", ")})${anyAmbiguous ? " and at least one ambiguous boundary" : ""} — intake refuses it until the user selects the span set`,
    };
  return {
    ok: true,
    selectionRequired,
    regimes,
    selected: selectionRequired ? chosen : spans.map((s) => s.id),
    reason: selectionRequired
      ? "user-validated span set accepted"
      : "single static span — no selection needed",
  };
}

// CLI: a read-only self-description of the thresholds these gates enforce.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  console.log(JSON.stringify({ qualityThresholds: QUALITY_THRESHOLDS }, null, 2));
  process.exit(0);
}
