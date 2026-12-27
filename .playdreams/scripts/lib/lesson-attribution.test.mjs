// Attribution is computed from the classifier and the line's source, never read from the text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { attribute } from "./lesson-attribution.mjs";

const ART = "A limited color palette keeps sprites readable at small sizes on phone screens.";
const GROWTH = "A store listing whose first screenshot shows the core gameplay converts better.";
const NEUTRAL =
  "Pool projectiles instead of instancing them each shot, because allocation spikes stutter.";
const TWO = "Settle the art direction before the store listing, so key art and copy agree.";

test("an art claim from an implementer files under jen", () => {
  assert.deepEqual(
    attribute({
      source: "dispatch",
      subagentType: "general-purpose",
      claim: ART,
      projectEngine: "godot",
    }),
    { role: "jen", engine: "any" },
  );
});

test("a growth claim from a Jen dispatch files under dani", () => {
  assert.equal(attribute({ source: "dispatch", subagentType: "jen", claim: GROWTH }).role, "dani");
});

test("a neutral claim from a Civi dispatch stays with civi", () => {
  assert.deepEqual(
    attribute({ source: "dispatch", subagentType: "civi", claim: NEUTRAL, projectEngine: "godot" }),
    { role: "civi", engine: "any" },
  );
});

test("a neutral claim from main goes to engineering with the project engine", () => {
  assert.deepEqual(
    attribute({ source: "main", claim: NEUTRAL, projectEngine: "Godot", lineEngine: "unity" }),
    { role: "engineering", engine: "godot" },
  );
});

test("a neutral claim from a generated agent goes to engineering", () => {
  for (const subagentType of ["pd-implementer", "pd-reviewer"])
    assert.deepEqual(
      attribute({ source: "dispatch", subagentType, claim: NEUTRAL, projectEngine: "godot" }),
      { role: "engineering", engine: "godot" },
    );
});

test("no known engine drops an engineering line", () => {
  assert.deepEqual(attribute({ source: "main", claim: NEUTRAL, projectEngine: "" }), {
    drop: "no-engine",
  });
  assert.deepEqual(
    attribute({ source: "dispatch", subagentType: "Explore", claim: NEUTRAL, projectEngine: null }),
    { drop: "no-engine" },
  );
});

test("a two-domain claim: dropped from main, kept by a dispatch whose domain is among them", () => {
  assert.deepEqual(attribute({ source: "main", claim: TWO, projectEngine: "godot" }), {
    drop: "multi-domain",
  });
  assert.equal(attribute({ source: "dispatch", subagentType: "jen", claim: TWO }).role, "jen");
  assert.deepEqual(attribute({ source: "dispatch", subagentType: "civi", claim: TWO }), {
    drop: "multi-domain",
  });
});
