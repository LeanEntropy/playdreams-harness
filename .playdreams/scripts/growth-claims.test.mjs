// A33: every claim row Dani writes cites a GDD section, a feature or a decision id; growth-validate
// flags the uncited ones (advisory warnings — an invented feature claim once shipped in a store plan).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { claimCitation, listingNotesWarnings, uncitedClaimWarnings } from "./growth-claims.mjs";
import {
  GROWTH_MODEL_SCHEMA,
  validateGrowthModel,
  validateGrowthModelFile,
} from "./growth-validate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const schema = () => JSON.parse(readFileSync(GROWTH_MODEL_SCHEMA, "utf8"));

test("claimCitation accepts GDD sections, feature files/ids and decision ids", () => {
  assert.equal(claimCitation("Daily puzzle — GDD §4.2"), "GDD §4.2");
  assert.equal(claimCitation("see docs/GDD.md#streaks"), "GDD.md#streaks");
  assert.equal(claimCitation("docs/features/streak-bonus.md"), "docs/features/streak-bonus.md");
  assert.equal(claimCitation("feature: F03"), "feature: F03");
  assert.equal(claimCitation("owner ruling D-12"), "D-12");
  assert.equal(claimCitation("DL-162 relax order"), "DL-162");
  assert.equal(claimCitation("a gift every day"), null);
  assert.equal(claimCitation("the GDD says so"), null, "naming the GDD is not citing a section");
  assert.equal(claimCitation(undefined), null);
});

test("uncitedClaimWarnings flags differentiator evidence and approved claims with no citation", () => {
  const w = uncitedClaimWarnings({
    positioning: {
      differentiators: [
        { claim: "relaxing", evidence: "GDD §2" },
        { claim: "a gift every day", evidence: "the game is generous" },
      ],
      approvedClaims: [
        "No timers (GDD §3.1)",
        "A gift every day",
        { claim: "Offline play", source: "feature: OFFLINE" },
        { claim: "Weekly events", source: "planned" },
      ],
    },
  });
  assert.equal(w.length, 3);
  assert.match(w[0], /differentiators\[1\]\.evidence/);
  assert.match(w[1], /approvedClaims\[1\].*A gift every day/);
  assert.match(w[2], /approvedClaims\[3\].*Weekly events/);
  assert.match(w[0], /GDD §<section>.*D-<n>/);
});

test("validateGrowthModel: the object claim form passes the schema; uncited claims warn, never error", () => {
  const m = {
    meta: { schemaVersion: 1 },
    positioning: {
      audience: { primary: "a" },
      hook: "h",
      promise: "p",
      differentiators: [{ claim: "c", evidence: "GDD §2" }],
      approvedClaims: [{ claim: "c", source: "GDD §2" }, "A gift every day"],
    },
  };
  const r = validateGrowthModel(m, schema());
  assert.deepEqual(
    r.errors.filter((e) => /approvedClaims/.test(e)),
    [],
  );
  assert.equal(r.warnings.filter((x) => /cites no GDD/.test(x)).length, 1);
});

test("listingNotesWarnings checks every list row under an Approved claims heading", () => {
  const notes = [
    "# Listing notes",
    "## Hook",
    "- cosy mahjong, no timers",
    "## Approved claims",
    "- No timers — GDD §3.1",
    "- A gift every day",
    "  continuation line of the row above",
    "- Offline play (docs/features/offline.md)",
    "## Prohibited claims",
    "- #1 puzzle game",
  ].join("\n");
  const w = listingNotesWarnings(notes, "listing-notes.md");
  assert.equal(w.length, 1);
  assert.match(w[0], /listing-notes\.md:6: "A gift every day"/);
});

test("validateGrowthModelFile folds listing-notes warnings in, model present or absent", () => {
  const dir = makeTempDir("growth-claims-");
  const notesPath = join(dir, "listing-notes.md");
  writeFileSync(notesPath, "## Approved claims\n- A gift every day\n");
  const r = validateGrowthModelFile({ modelPath: join(dir, "nope.json"), notesPath });
  assert.equal(r.absent, true);
  assert.equal(r.ok, true);
  assert.equal(r.warnings.length, 1);
});
