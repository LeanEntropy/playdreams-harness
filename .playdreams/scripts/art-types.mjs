#!/usr/bin/env node
// art-types — the ART TYPE layer of the art stage.
//
// Phase A asked "how many pieces is this entity?" and recorded every count as a
// LOWER BOUND, because the footage sees a composite and never the authoring. The
// director has retired that bar for COMPOSITION questions (art-production-intent.md):
// where the footage under-determines how something was put together, CHOOSE, then
// run a refutation check. What is NOT relaxed is the ART TYPE — a mesh vs a flat
// sprite, three parallax layers vs one static backdrop, which action fires which
// effect. No texture swap repairs those, so they must be decided from the footage.
//
// This module holds the decidable parts of that judgement: the kind enum, the
// two measurement-to-verdict functions actually used to produce art-types.json,
// and a validator that the artifact conforms to the choose-then-refute contract.

/** Art types. Extending this enum requires a footage reason recorded on the element. */
export const ART_KINDS = Object.freeze([
  "mesh-3d",
  "sprite-2d",
  "texture",
  "animated-character",
  "background-layer",
  "ui-element",
  "vfx",
  "font-or-text",
]);

/** Never present a choice as a measurement. */
export const PROVENANCE = Object.freeze(["observed", "user-specified", "chosen-not-refuted"]);

export const REFUTATION_RESULTS = Object.freeze(["refuted", "not-refuted", "not-checkable"]);

/**
 * Which action fires an effect, from per-event response samples.
 *
 * Each key is an event class; each value the array of peak effect responses in the
 * window after events of that class. The verdict is the class whose median response
 * clears the quiet baseline by `minRatio`, with `arrivalNoMatch` acting as the
 * control: an effect that fires on the TAP must respond there too, because a tap
 * that fills a tray slot without completing a pair is still a tap.
 */
export function triggerVerdict(samples, { minRatio = 2 } = {}) {
  const need = ["quiet", "arrivalNoMatch", "arrivalWithMatch", "departure"];
  for (const k of need) {
    if (!Array.isArray(samples[k]) || samples[k].length === 0) {
      throw new Error(`triggerVerdict: samples.${k} must be a non-empty array`);
    }
  }
  const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const medians = Object.fromEntries(need.map((k) => [k, med(samples[k])]));
  const base = Math.max(medians.quiet, 1);
  const ratios = Object.fromEntries(need.map((k) => [k, medians[k] / base]));
  const tapFires = ratios.arrivalNoMatch >= minRatio;
  const matchFires = ratios.departure >= minRatio;
  let trigger = "undetermined";
  if (matchFires && !tapFires) trigger = "match-resolved";
  else if (tapFires && !matchFires) trigger = "tile-tapped";
  else if (tapFires && matchFires) trigger = "both";
  else trigger = "neither-above-baseline";
  return {
    trigger,
    medians,
    ratios,
    // How far the two candidate triggers separate. 1 means they are indistinguishable.
    separation: medians.arrivalNoMatch > 0 ? medians.departure / medians.arrivalNoMatch : Infinity,
    n: Object.fromEntries(need.map((k) => [k, samples[k].length])),
  };
}

/**
 * Does the background scroll, and in how many depth bands?
 *
 * `probes` are long-baseline block matches on backdrop-only bands: for each we
 * have the SAD at zero displacement and the SAD at the best displacement found.
 * A parallax scroll leaves two fingerprints — zero displacement stops being the
 * best match, and the recovered displacement differs BETWEEN depth bands. Absent
 * both, the backdrop is one static plane however painted it looks.
 */
export function parallaxVerdict(probes, { gainFloorPct = 15, driftFloorPx = 2 } = {}) {
  if (!Array.isArray(probes) || probes.length === 0) {
    throw new Error("parallaxVerdict: probes required");
  }
  const enriched = probes.map((p) => ({
    ...p,
    gainPct: p.sadAtZero > 0 ? (100 * (p.sadAtZero - p.sadAtBest)) / p.sadAtZero : 0,
  }));
  const moved = enriched.filter(
    (p) => p.gainPct >= gainFloorPct && Math.hypot(p.bestDx, p.bestDy) >= driftFloorPx,
  );
  const byBand = new Map();
  for (const p of enriched) {
    if (!byBand.has(p.band)) byBand.set(p.band, []);
    byBand.get(p.band).push(p);
  }
  const scrolls = moved.length > 0;
  return {
    scrolls,
    // Depth bands only count as separate parallax layers once they demonstrably
    // move by DIFFERENT amounts. A static backdrop is one layer, not zero.
    layers: scrolls ? new Set(moved.map((p) => `${p.bestDx},${p.bestDy}`)).size : 1,
    bandsProbed: byBand.size,
    probesMoved: moved.length,
    probesTotal: enriched.length,
    maxGainPct: Math.max(...enriched.map((p) => p.gainPct)),
    zeroShiftIsBest: enriched.filter((p) => p.bestDx === 0 && p.bestDy === 0).length,
  };
}

function pushIf(errors, cond, msg) {
  if (cond) errors.push(msg);
}

/** One art element against the contract. Returns the list of violations. */
export function validateElement(el, index = 0) {
  const errors = [];
  const at = (m) => `element[${index}] ${el && el.id ? `"${el.id}"` : ""}: ${m}`;
  if (!el || typeof el !== "object") return [at("not an object")];
  pushIf(errors, typeof el.id !== "string" || !el.id, at("id must be a non-empty string"));
  pushIf(errors, typeof el.entity !== "string" || !el.entity, at("entity must be non-empty"));
  pushIf(errors, !ART_KINDS.includes(el.kind), at(`kind "${el.kind}" is not in ART_KINDS`));
  pushIf(
    errors,
    !PROVENANCE.includes(el.provenance),
    at(`provenance "${el.provenance}" is not in PROVENANCE`),
  );
  pushIf(errors, typeof el.evidence !== "string" || !el.evidence, at("evidence must be non-empty"));

  const c = el.composition;
  if (!c || typeof c !== "object") {
    errors.push(at("composition block is required"));
  } else {
    pushIf(errors, typeof c.chosen !== "string" || !c.chosen, at("composition.chosen required"));
    pushIf(errors, !Array.isArray(c.alternatives), at("composition.alternatives must be an array"));
    pushIf(
      errors,
      typeof c.rationale !== "string" || !c.rationale,
      at("composition.rationale required"),
    );
    const r = c.refutation;
    if (!r || typeof r !== "object") {
      errors.push(at("composition.refutation block is required"));
    } else {
      pushIf(
        errors,
        typeof r.wouldContradict !== "string" || !r.wouldContradict,
        at("refutation.wouldContradict required"),
      );
      pushIf(
        errors,
        typeof r.checked !== "string" || !r.checked,
        at("refutation.checked required"),
      );
      pushIf(
        errors,
        !REFUTATION_RESULTS.includes(r.result),
        at(`refutation.result "${r?.result}" is not in REFUTATION_RESULTS`),
      );
      // A refuted choice must not still be the chosen one.
      pushIf(
        errors,
        r.result === "refuted",
        at("refutation.result is 'refuted' — the chosen option must be replaced"),
      );
    }
  }

  const rep = el.replaceability;
  if (!rep || typeof rep !== "object") {
    errors.push(at("replaceability block is required"));
  } else {
    pushIf(
      errors,
      typeof rep.unit !== "string" || !rep.unit,
      at("replaceability.unit must say what ONE replacement asset is"),
    );
  }

  // Kind-specific obligations — the three the director named by name.
  if (el.kind === "vfx") {
    const t = el.trigger;
    if (!t || typeof t !== "object") errors.push(at("a vfx element must carry a trigger block"));
    else {
      pushIf(
        errors,
        typeof t.action !== "string" || !t.action,
        at('trigger.action required (may be "unknown")',
      ));
      pushIf(
        errors,
        !PROVENANCE.includes(t.provenance) && t.provenance !== "unknown",
        at(`trigger.provenance "${t.provenance}" invalid`),
      );
    }
  }
  if (el.kind === "background-layer") {
    const p = el.parallax;
    if (!p || typeof p !== "object") {
      errors.push(at("a background-layer must carry a parallax block"));
    } else {
      pushIf(errors, typeof p.scrolls !== "boolean", at("parallax.scrolls must be a boolean"));
      pushIf(
        errors,
        !Number.isInteger(p.layers) || p.layers < 1,
        at("parallax.layers must be >= 1",
      ));
      pushIf(
        errors,
        typeof p.evidence !== "string" || !p.evidence,
        at("parallax.evidence required",
      ));
    }
  }
  if (el.kind === "animated-character") {
    pushIf(
      errors,
      !Array.isArray(el.animation?.observedMotion) || el.animation.observedMotion.length === 0,
      at("an animated-character must list animation.observedMotion"),
    );
  }
  // Never present a choice as a measurement.
  if (el.provenance === "chosen-not-refuted") {
    pushIf(
      errors,
      el.composition?.refutation?.result === "refuted",
      at("chosen-not-refuted but the refutation refuted it"),
    );
  }
  return errors;
}

/** The whole artifact. */
export function validateArtTypes(doc) {
  const errors = [];
  if (!doc || typeof doc !== "object") return { ok: false, errors: ["document is not an object"] };
  pushIf(errors, doc.schemaVersion !== 1, "schemaVersion must be 1");
  pushIf(
    errors,
    !Array.isArray(doc.elements) || doc.elements.length === 0,
    "elements must be a non-empty array",
  );
  if (Array.isArray(doc.elements)) {
    const seen = new Set();
    doc.elements.forEach((el, i) => {
      errors.push(...validateElement(el, i));
      if (el && typeof el.id === "string") {
        if (seen.has(el.id)) errors.push(`duplicate element id "${el.id}"`);
        seen.add(el.id);
      }
    });
    // The director asked these three questions by name; the artifact must answer them.
    pushIf(
      errors,
      !doc.elements.some((e) => e.kind === "background-layer"),
      "no background-layer element — the parallax question is unanswered",
    );
    pushIf(
      errors,
      !doc.elements.some((e) => e.kind === "vfx"),
      "no vfx element — the trigger question is unanswered",
    );
    pushIf(
      errors,
      doc.animatedCharacterAnswer === undefined,
      "animatedCharacterAnswer must be stated explicitly, even if none",
    );
  }
  return { ok: errors.length === 0, errors };
}

/** Element counts by kind — the headline the stage reports. */
export function countByKind(doc) {
  const out = Object.fromEntries(ART_KINDS.map((k) => [k, 0]));
  for (const el of doc.elements ?? []) if (el && out[el.kind] !== undefined) out[el.kind] += 1;
  return out;
}
