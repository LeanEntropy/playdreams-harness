// @policy-test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TAGS as GDD_TAGS } from "./gdd-provenance.mjs";
import { repoRoot } from "./paths.mjs";
import {
  DISPOSITIONS as ABSENCE_DISPOSITIONS,
  LIMIT_KINDS as ABSENCE_LIMITS,
} from "./reference-absence.mjs";
import { MODES as ISOLATION_MODES_OWNER } from "./reference-isolation.mjs";
import { KINDS as MEASUREMENT_KINDS_OWNER } from "./reference-measurements.mjs";

import {
  BOUND_KINDS,
  CITATION_PARTS,
  CLOSURE_BASES,
  DISPOSITIONS,
  EARLY_ANCHORED_PROPERTIES,
  ISOLATION_MODES,
  LATE_ANCHORED_PROPERTIES,
  LIMIT_KINDS,
  MEASUREMENT_KINDS,
  PROVENANCE_TAGS,
  REVEAL_CHANNELS,
  TEMPORAL_PROPERTIES,
  TEMPORAL_PROPERTY_ANCHOR,
  VOCABULARY,
} from "./reference-vocabulary.mjs";

const ROOT = repoRoot(import.meta.url);
const read = (p) => readFileSync(join(ROOT, p), "utf8");

// ── one home, and every owner reads from it ─────────────────────────────────
test("each owning script exposes the CANONICAL values, not its own copy", () => {
  assert.equal(ABSENCE_LIMITS, LIMIT_KINDS, "same array identity — a copy would drift");
  assert.equal(ABSENCE_DISPOSITIONS, DISPOSITIONS);
  assert.equal(GDD_TAGS, PROVENANCE_TAGS);
  assert.equal(MEASUREMENT_KINDS_OWNER, MEASUREMENT_KINDS);
  assert.equal(ISOLATION_MODES_OWNER, ISOLATION_MODES);
});

// These two build their own lists for good reason (each row carries a title and a why),
// so identity is impossible — but the ORDER and MEMBERSHIP must still agree.
// ── the prose must not drift from the code ──────────────────────────────────
// This is what makes de-duplication structural rather than aspirational: a skill that
// restates an enum is fine, and a skill that restates it WRONG is a red suite.
const SURFACES = [
  ".playdreams/commands/start-from-reference.md",
  ".playdreams/skills/reference-absence-list/SKILL.md",
  ".playdreams/skills/reference-gdd-terminus/SKILL.md",
  ".playdreams/skills/reference-verification/SKILL.md",
  ".playdreams/skills/reference-measurement-anchoring/SKILL.md",
  ".playdreams/skills/reference-art-production/SKILL.md",
  ".playdreams/skills/reference-game-intake/SKILL.md",
];

test("no surface names a limit kind, disposition or provenance tag that does not exist", () => {
  // The failure this catches: a skill that still says `partial` or `deferred` after the
  // enum changed reads with the same authority as the code and says something else.
  const inventedLimit = /\b(limitKind|limit kind)s?\s*[:=]?\s*`?([a-z-]+)`?/gi;
  for (const s of SURFACES) {
    const text = read(s);
    for (const m of text.matchAll(inventedLimit)) {
      const word = m[2]?.toLowerCase();
      if (!word || word.length < 4) continue;
      if (["one", "the", "must", "and", "kinds", "kind"].includes(word)) continue;
      assert.ok(
        LIMIT_KINDS.includes(word) || !LIMIT_KINDS.some((k) => k.startsWith(word.slice(0, 4))),
        `${s} names limitKind "${word}", which is not one of ${LIMIT_KINDS.join(", ")}`,
      );
    }
  }
});

test("every disposition the prose names is a real one", () => {
  const known = new Set(DISPOSITIONS);
  // Backticked tokens that LOOK like dispositions (hyphenated, lowercase) inside a
  // paragraph that mentions coverage or disposition.
  const suspicious = /`(no-further-[a-z-]+|declined-[a-z-]+|supplied|requested|open)`/g;
  for (const s of SURFACES)
    for (const m of read(s).matchAll(suspicious))
      assert.ok(
        known.has(m[1]),
        `${s} names disposition "${m[1]}", which is not one of ${DISPOSITIONS.join(", ")}`,
      );
});

test("every provenance tag the prose names is a real one", () => {
  const known = new Set(PROVENANCE_TAGS);
  for (const s of SURFACES)
    for (const m of read(s).matchAll(
      /\[(observed|inferred|user-specified|unknown-unfilmed|assumed|measured|verified)\]/g,
    ))
      assert.ok(
        known.has(m[1]),
        `${s} uses provenance tag [${m[1]}], which gdd-provenance would reject — the prose and the linter must not disagree`,
      );
});

// ── the temporal family ─────────────────────────────────────────────────────
// The anchor a claim owes is a property of the QUESTION, never of the kind, so the split lives in
// the vocabulary where more than one surface can read it rather than inside the validator.
test("every temporal property declares an anchor, and the split is 2 early / 6 late", () => {
  assert.equal(TEMPORAL_PROPERTIES.length, 8);
  assert.deepEqual(EARLY_ANCHORED_PROPERTIES, ["initial-count", "resource-budget"]);
  assert.deepEqual(LATE_ANCHORED_PROPERTIES, [
    "content-census",
    "depth",
    "capacity",
    "termination",
    "spawn-budget",
    "reveal-order",
  ]);
  // Every property says what it MEASURES, not just which end it anchors to — the `what` is what the
  // refusal message quotes back, so a reader learns the rule instead of only being blocked.
  for (const p of TEMPORAL_PROPERTIES) {
    const e = TEMPORAL_PROPERTY_ANCHOR[p];
    assert.ok(["early", "late"].includes(e.anchor), `${p} must anchor early or late`);
    assert.ok(
      typeof e.what === "string" && e.what.trim().length > 20,
      `${p} must say what it measures`,
    );
  }
  assert.equal(
    EARLY_ANCHORED_PROPERTIES.length + LATE_ANCHORED_PROPERTIES.length,
    TEMPORAL_PROPERTIES.length,
  );
});

test("the reveal channels, closure bases and bound kinds are the sizes the rule is written against", () => {
  assert.equal(REVEAL_CHANNELS.length, 8);
  assert.equal(CLOSURE_BASES.length, 4);
  assert.deepEqual(BOUND_KINDS, ["exact", "lower", "upper"]);
  // The two closure bases that mean LOWER BOUND, which the temporal rule keys off by name.
  for (const b of ["open", "lattice-complete"]) assert.ok(CLOSURE_BASES.includes(b), b);
  // The channels whose evidential weight is decisive, and the ones that are corroborating only.
  for (const c of ["destruction-reveal", "rotation-reveal"])
    assert.ok(REVEAL_CHANNELS.includes(c), c);
  for (const c of ["occlusion-order-change", "apparent-size", "shadow-separation"])
    assert.ok(REVEAL_CHANNELS.includes(c), c);
});

test("the CLI publishes the temporal family — a surface that cannot read it will restate it wrong", () => {
  const r = spawnSync(
    process.execPath,
    [join(ROOT, ".playdreams/scripts/reference-vocabulary.mjs")],
    { windowsHide: true, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  for (const k of [
    "TEMPORAL_PROPERTIES",
    "LATE_ANCHORED_PROPERTIES",
    "EARLY_ANCHORED_PROPERTIES",
    "REVEAL_CHANNELS",
    "CLOSURE_BASES",
    "BOUND_KINDS",
  ])
    assert.ok(Array.isArray(out[k]) && out[k].length, `${k} must be published by the CLI`);
  assert.deepEqual(out.TEMPORAL_PROPERTIES, TEMPORAL_PROPERTIES);
});

test("the vocabulary exports exactly what it documents, and every entry is non-empty", () => {
  for (const [name, values] of Object.entries(VOCABULARY)) {
    assert.ok(Array.isArray(values) && values.length, `${name} must be a non-empty array`);
    assert.equal(new Set(values).size, values.length, `${name} has a duplicate`);
  }
  assert.deepEqual(CITATION_PARTS, ["clip", "frame", "extraction", "fps"]);
});
