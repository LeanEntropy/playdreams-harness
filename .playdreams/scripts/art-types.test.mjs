import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ART_KINDS,
  countByKind,
  PROVENANCE,
  parallaxVerdict,
  REFUTATION_RESULTS,
  triggerVerdict,
  validateArtTypes,
  validateElement,
} from "./art-types.mjs";
import { skipInPublicClone } from "./lib/dev-repo.fixtures.test.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
// The artifact lives on the TRACKED dev surface, not under .playdreams/var/ — var/ is
// gitignored per-project runtime state, so a fresh clone had no art-types.json and these
// assertions could not run at all. This test never ships (*.test.mjs), so pointing it at
// harness-dev/ is allowed by the ship-boundary content guard.
const ARTIFACT = join(HERE, "..", "..", "harness-dev", "reference", "art-types.json");

function element(over = {}) {
  return {
    id: "x",
    entity: "e",
    kind: "sprite-2d",
    provenance: "observed",
    evidence: "measured",
    composition: {
      chosen: "a",
      alternatives: ["b"],
      refutation: { wouldContradict: "w", checked: "c", result: "not-refuted" },
      rationale: "r",
    },
    replaceability: { unit: "one PNG" },
    ...over,
  };
}

test("enums are closed and non-overlapping", () => {
  assert.equal(ART_KINDS.length, 8);
  assert.ok(ART_KINDS.includes("mesh-3d") && ART_KINDS.includes("background-layer"));
  assert.deepEqual([...PROVENANCE], ["observed", "user-specified", "chosen-not-refuted"]);
  assert.deepEqual([...REFUTATION_RESULTS], ["refuted", "not-refuted", "not-checkable"]);
});

test("validateElement accepts a well-formed element and names every omission", () => {
  assert.deepEqual(validateElement(element()), []);
  assert.match(
    validateElement(element({ kind: "hologram" }))[0],
    /kind "hologram" is not in ART_KINDS/,
  );
  assert.match(validateElement(element({ provenance: "guessed" }))[0], /provenance "guessed"/);
  assert.match(
    validateElement(element({ composition: undefined }))[0],
    /composition block is required/,
  );
  assert.match(
    validateElement(element({ replaceability: undefined }))[0],
    /replaceability block is required/,
  );
});

test("a refuted choice is a hard error — the chosen option must be replaced", () => {
  const bad = element();
  bad.composition.refutation.result = "refuted";
  assert.match(validateElement(bad).join(" "), /must be replaced/);
});

test("kind-specific obligations: a trigger, a parallax block, and observed motion", () => {
  assert.match(validateElement(element({ kind: "vfx" })).join(" "), /must carry a trigger block/);
  const trigger = { action: "match resolved", provenance: "observed" };
  assert.deepEqual(validateElement(element({ kind: "vfx", trigger })), []);
  assert.match(
    validateElement(element({ kind: "background-layer" })).join(" "),
    /must carry a parallax block/,
  );
  const parallax = { scrolls: false, layers: 0, evidence: "e" };
  assert.match(
    validateElement(element({ kind: "background-layer", parallax })).join(" "),
    /parallax\.layers must be >= 1/,
  );
  assert.match(
    validateElement(element({ kind: "animated-character" })).join(" "),
    /animation.observedMotion/,
  );
});

test("triggerVerdict separates a match trigger from a tap trigger on the real measurements", () => {
  // The medians actually measured over the 1949-frame clip: transient blue-shard
  // pixel count, peak in the 1.5s window after each event class.
  const v = triggerVerdict({
    quiet: [545],
    arrivalNoMatch: [92],
    arrivalWithMatch: [1070],
    departure: [1181],
  });
  assert.equal(v.trigger, "match-resolved");
  assert.ok(v.ratios.departure > 2, "the match response clears the ambient baseline");
  assert.ok(v.ratios.arrivalNoMatch < 1, "a tap with no match sits BELOW the ambient baseline");
  assert.ok(v.separation > 10, `match/tap separation should be a decade, got ${v.separation}`);
});

test("triggerVerdict would report a tap trigger if the control had responded", () => {
  const s = (noMatch, withMatch, dep) => ({
    quiet: [100],
    arrivalNoMatch: [noMatch],
    arrivalWithMatch: [withMatch],
    departure: [dep],
  });
  assert.equal(triggerVerdict(s(900, 950, 110)).trigger, "tile-tapped");
  assert.equal(triggerVerdict(s(900, 950, 900)).trigger, "both");
  assert.equal(triggerVerdict(s(110, 120, 130)).trigger, "neither-above-baseline");
});

test("triggerVerdict refuses to answer without the no-match control", () => {
  assert.throws(
    () => triggerVerdict({ quiet: [1], arrivalWithMatch: [2], departure: [3] }),
    /samples.arrivalNoMatch/,
  );
});

test("parallaxVerdict reports one static layer on the measured backdrop probes", () => {
  // Real long-baseline SAD probes on backdrop-only bands (art-types-work).
  const probes = [
    { band: "upper-gap", sadAtZero: 5.07, sadAtBest: 5.07, bestDx: 0, bestDy: 0 },
    { band: "lower-gap", sadAtZero: 1.01, sadAtBest: 1.01, bestDx: 0, bestDy: 0 },
    { band: "top-strip", sadAtZero: 1.31, sadAtBest: 1.31, bestDx: 0, bestDy: 0 },
    { band: "upper-gap", sadAtZero: 3.93, sadAtBest: 3.93, bestDx: 0, bestDy: 0 },
    { band: "lower-gap", sadAtZero: 4.57, sadAtBest: 4.52, bestDx: -8, bestDy: -3 },
    { band: "upper-gap", sadAtZero: 17.23, sadAtBest: 15.92, bestDx: -8, bestDy: 8 },
    { band: "top-strip", sadAtZero: 8.37, sadAtBest: 7.63, bestDx: 8, bestDy: -8 },
    { band: "upper-gap", sadAtZero: 25.63, sadAtBest: 23.38, bestDx: -5, bestDy: -5 },
  ];
  const v = parallaxVerdict(probes);
  assert.equal(v.scrolls, false);
  assert.equal(v.layers, 1);
  assert.equal(v.bandsProbed, 3);
  assert.ok(
    v.maxGainPct < 15,
    `no probe reaches the gain floor; max was ${v.maxGainPct.toFixed(1)}%`,
  );
});

test("parallaxVerdict does detect a real scroll with differing per-band displacement", () => {
  const v = parallaxVerdict([
    { band: "far", sadAtZero: 40, sadAtBest: 4, bestDx: -2, bestDy: 0 },
    { band: "mid", sadAtZero: 40, sadAtBest: 3, bestDx: -6, bestDy: 0 },
    { band: "near", sadAtZero: 40, sadAtBest: 2, bestDx: -12, bestDy: 0 },
  ]);
  assert.equal(v.scrolls, true);
  assert.equal(v.layers, 3);
});

test("the published art-types.json validates against the contract", (t) => {
  if (skipInPublicClone(t)) return;
  const doc = JSON.parse(readFileSync(ARTIFACT, "utf8"));
  const { ok, errors } = validateArtTypes(doc);
  assert.deepEqual(errors, [], `art-types.json is invalid:\n${errors.join("\n")}`);
  assert.ok(ok);
});

test("the artifact answers the three questions the director named", (t) => {
  if (skipInPublicClone(t)) return;
  const doc = JSON.parse(readFileSync(ARTIFACT, "utf8"));

  // 1. parallax, with a layer count
  assert.equal(doc.parallaxAnswer.scrolls, false);
  assert.equal(doc.parallaxAnswer.layers, 1);
  assert.ok(doc.parallaxAnswer.evidence.length > 100);

  // 2. every vfx names its triggering action
  const vfx = doc.elements.filter((e) => e.kind === "vfx");
  assert.ok(vfx.length >= 10, `expected the full vfx inventory, got ${vfx.length}`);
  for (const v of vfx) assert.ok(v.trigger.action.length > 0, `${v.id} has no trigger.action`);

  // The correction the stage exists to make: the shatter is a MATCH effect, not a tap effect.
  const shatter = doc.elements.find((e) => e.id === "vfx-tile-shatter");
  assert.equal(shatter.trigger.provenance, "observed");
  assert.match(shatter.trigger.action, /MATCH RESOLVED/);
  assert.match(shatter.trigger.action, /NOT.*tapping/i);

  // 3. animated character, stated plainly either way
  assert.equal(doc.animatedCharacterAnswer.present, true);
  assert.ok(doc.elements.some((e) => e.kind === "animated-character"));
});

test("no choice is presented as a measurement", (t) => {
  if (skipInPublicClone(t)) return;
  const doc = JSON.parse(readFileSync(ARTIFACT, "utf8"));
  for (const el of doc.elements) {
    const r = el.composition.refutation;
    if (el.provenance === "observed") {
      assert.ok(
        r.result === "not-refuted" || r.result === "not-checkable",
        `${el.id}: an observed element cannot carry a refuted composition`,
      );
    }
    // A not-checkable refutation must not be dressed up as observed provenance on
    // the composition itself — the rationale has to carry the tie-breaker.
    if (r.result === "not-checkable") {
      assert.ok(
        r.checked.length > 20,
        `${el.id}: not-checkable still requires saying what was looked for`,
      );
    }
  }
});

test("every element says what ONE replacement asset is", (t) => {
  if (skipInPublicClone(t)) return;
  const doc = JSON.parse(readFileSync(ARTIFACT, "utf8"));
  for (const el of doc.elements) {
    assert.ok(el.replaceability.unit.length > 0, `${el.id} has no replaceability.unit`);
  }
});

test("countByKind covers every element exactly once", (t) => {
  if (skipInPublicClone(t)) return;
  const doc = JSON.parse(readFileSync(ARTIFACT, "utf8"));
  const counts = countByKind(doc);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  assert.equal(total, doc.elements.length, "an element carries a kind outside ART_KINDS");
});
