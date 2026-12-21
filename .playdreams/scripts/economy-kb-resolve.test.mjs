import assert from "node:assert/strict";
import { test } from "node:test";
import {
  longestPrefix,
  resolveGenre,
  resolveParams,
  resolveRoleDefault,
  taxonomyHasPath,
} from "./economy-kb.mjs";

// A small inline KB (the real data is authored by a later Fable pass) exercising the resolvers.
const kb = {
  genres: {
    "casual-puzzle": {
      archetypeId: "casual-puzzle",
      roleDefaults: {
        "hard-primary": { id: "gems", start: 20 },
        energy: { id: "lives", start: 5, max: 5 },
      },
      featureOverrides: { energy: { regenMinutes: 15 } },
    },
    "midcore-rpg": {
      archetypeId: "midcore-rpg",
      roleDefaults: { "hard-primary": { id: "crystals", start: 100 } },
      featureOverrides: {},
    },
  },
  features: {
    energy: {
      featureId: "energy",
      params: {
        default: { cap: 5, regenMinutes: 30 },
        byGenre: {
          "casual/puzzle": { cap: 5, regenMinutes: 20 },
          "mid-core": { cap: 60, regenMinutes: 5 },
        },
      },
    },
    "daily-bonus": { featureId: "daily-bonus" },
  },
  genreMap: {
    "casual/puzzle": { archetype: "casual-puzzle", canonicalFeatures: ["energy", "daily-bonus"] },
    "mid-core": { archetype: "midcore-rpg", canonicalFeatures: ["energy"] },
    default: { archetype: "casual-puzzle", canonicalFeatures: ["daily-bonus"] },
  },
};

test("longestPrefix walks slash segments, longest first, else undefined", () => {
  const keys = ["casual/puzzle", "mid-core"];
  assert.equal(longestPrefix("casual/puzzle/match-3", keys), "casual/puzzle");
  assert.equal(longestPrefix("casual/puzzle", keys), "casual/puzzle");
  assert.equal(longestPrefix("mid-core/rpg/idle-rpg", keys), "mid-core");
  assert.equal(longestPrefix("casual", keys), undefined);
  assert.equal(longestPrefix("sports/racing", keys), undefined);
});

test("taxonomyHasPath accepts categories, subcategories, flat + nested genres, and default", () => {
  const tax = {
    categories: {
      casual: { subcategories: { puzzle: { genres: { "match-3": {} } } } },
      casino: { genres: { slots: {} } },
    },
  };
  assert.equal(taxonomyHasPath(tax, "casual"), true);
  assert.equal(taxonomyHasPath(tax, "casual/puzzle"), true);
  assert.equal(taxonomyHasPath(tax, "casual/puzzle/match-3"), true);
  assert.equal(taxonomyHasPath(tax, "casino/slots"), true);
  assert.equal(taxonomyHasPath(tax, "default"), true);
  assert.equal(taxonomyHasPath(tax, "casual/nope"), false);
  assert.equal(taxonomyHasPath(tax, "nope"), false);
  assert.equal(taxonomyHasPath(tax, "casual/puzzle/nope"), false);
});

test("resolveGenre: exact/prefix hit, default fallback, and total miss", () => {
  const exact = resolveGenre({ genreId: "casual/puzzle/match-3", kb });
  assert.equal(exact.archetype, "casual-puzzle");
  assert.equal(exact.matchedKey, "casual/puzzle");
  assert.deepEqual(exact.canonicalFeatures, ["energy", "daily-bonus"]);

  const mid = resolveGenre({ genreId: "mid-core/rpg/idle-rpg", kb });
  assert.equal(mid.archetype, "midcore-rpg");
  assert.equal(mid.matchedKey, "mid-core");

  const fell = resolveGenre({ genreId: "sports-driving/racing", kb });
  assert.equal(fell.archetype, "casual-puzzle");
  assert.equal(fell.matchedKey, "default");

  const miss = resolveGenre({
    genreId: "x/y",
    kb: { genreMap: { "a/b": { archetype: "z", canonicalFeatures: [] } } },
  });
  assert.equal(miss.archetype, undefined);
  assert.equal(miss.matchedKey, undefined);
  assert.deepEqual(miss.canonicalFeatures, []);
});

test("resolveParams precedence: default < byGenre[longest-prefix] < featureOverrides", () => {
  // casual/puzzle: byGenre lowers regen to 20, then the archetype override lowers it to 15.
  assert.deepEqual(resolveParams({ featureId: "energy", genreId: "casual/puzzle/match-3", kb }), {
    cap: 5,
    regenMinutes: 15,
  });
  // mid-core: byGenre bumps cap+regen; midcore-rpg has no energy override.
  assert.deepEqual(resolveParams({ featureId: "energy", genreId: "mid-core/rpg", kb }), {
    cap: 60,
    regenMinutes: 5,
  });
  // No byGenre prefix match, but the "default" genre-map key resolves to casual-puzzle, so its
  // featureOverride (regen 15) still applies over the plain default (regen 30).
  assert.deepEqual(resolveParams({ featureId: "energy", genreId: "unknown/genre", kb }), {
    cap: 5,
    regenMinutes: 15,
  });
  assert.deepEqual(resolveParams({ featureId: "ghost", genreId: "casual/puzzle", kb }), {});

  // Pure-default case (archetype with no override, no byGenre match, no default fallback).
  const plain = {
    genres: { a: { archetypeId: "a", featureOverrides: {} } },
    features: {
      f: { featureId: "f", params: { default: { x: 1, y: 2 }, byGenre: { "cat/sub": { y: 9 } } } },
    },
    genreMap: { "cat/sub": { archetype: "a", canonicalFeatures: [] } },
  };
  assert.deepEqual(resolveParams({ featureId: "f", genreId: "zzz/none", kb: plain }), {
    x: 1,
    y: 2,
  });
  assert.deepEqual(resolveParams({ featureId: "f", genreId: "cat/sub/deep", kb: plain }), {
    x: 1,
    y: 9,
  });
});

test("resolveRoleDefault resolves the archetype from the genre (or an explicit archetype)", () => {
  assert.deepEqual(
    resolveRoleDefault({ role: "hard-primary", genreId: "casual/puzzle/match-3", kb }),
    {
      id: "gems",
      start: 20,
    },
  );
  assert.deepEqual(resolveRoleDefault({ role: "hard-primary", genreId: "mid-core/rpg", kb }), {
    id: "crystals",
    start: 100,
  });
  assert.deepEqual(resolveRoleDefault({ role: "energy", archetype: "casual-puzzle", kb }), {
    id: "lives",
    start: 5,
    max: 5,
  });
  assert.equal(resolveRoleDefault({ role: "nope", genreId: "casual/puzzle", kb }), undefined);
});
