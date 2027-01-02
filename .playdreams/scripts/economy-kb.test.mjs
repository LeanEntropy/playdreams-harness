import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  KB_SCHEMA,
  loadKb,
  loadTaxonomy,
  TAXONOMY_PATH,
  taxonomyHasPath,
  taxonomyIds,
  validateKb,
} from "./economy-kb.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const schema = JSON.parse(readFileSync(KB_SCHEMA, "utf8"));

// --- fixtures ----------------------------------------------------------------------------------
const genreFixture = () => ({
  archetypeId: "casual-puzzle",
  kbVersion: 1,
  base: {
    currencies: [{ id: "coins", kind: "soft", start: 500, role: "soft-primary" }],
    faucets: [
      {
        id: "win",
        currency: "@soft",
        amount: { value: 50, source: "genre-guide" },
        per: "level_complete",
        role: "core-win",
      },
    ],
    drains: [
      {
        id: "gate",
        currency: "@soft",
        amount: 600,
        per: "tier_advance",
        optional: false,
        role: "gate",
      },
    ],
    progression: { unit: "level", tiers: [{ upTo: 20, winRate: 0.8, minutesPerAttempt: 3 }] },
    segments: [{ id: "f2p", share: 1, sessionsPerDay: 3, minutesPerSession: 8, iap: null }],
    monetization: { ads: { interstitialPerSession: 1, ecpmUsd: 10 } },
    churn: { baseline: { d1: 0.4, d7: 0.2, d30: 0.1 } },
    thresholds: { starvedDays: 2, inflationMultiple: 20 },
    horizonDays: 30,
  },
  roleDefaults: {
    "hard-primary": { id: "gems", start: 20 },
    energy: { id: "lives", start: 5, max: 5 },
  },
  featureOverrides: { energy: { regenMinutes: 20 } },
});

const energyFixture = () => ({
  featureId: "energy",
  title: "Energy / lives session limiter",
  aliases: ["lives", "stamina"],
  matchTerms: ["energy", "lives"],
  requires: [],
  recommends: ["iap-shop"],
  conflicts: [],
  needsRoles: [],
  intent: [
    {
      behaviour: "return for the refill",
      framing: "loss",
      strength: "soft",
      kpi: ["retention"],
      lever: "loss-aversion",
    },
    {
      behaviour: "pay to keep playing at 0",
      framing: "loss",
      strength: "hard",
      kpi: ["monetization"],
      lever: "sunk-cost",
    },
  ],
  adds: {
    currencies: [{ role: "energy", fromRoleDefault: true }],
    faucets: [
      {
        id: "regen",
        currency: "@self:energy",
        amount: { value: 5, source: "genre-guide" },
        per: "session_start",
        role: "energy-regen",
      },
    ],
    drains: [
      {
        id: "cost",
        currency: "@self:energy",
        amount: 1,
        per: "level_attempt",
        optional: false,
        limitsEvent: true,
        onFail: true,
        role: "energy-drain",
      },
    ],
  },
  patches: {},
  params: {
    default: { cap: 5, regenMinutes: 30 },
    byGenre: { "casual/puzzle": { cap: 5, regenMinutes: 20 } },
  },
  ranges: { unitUsd: { low: 0.02, high: 1.0, source: "direct", note: "$/life spans ~50x" } },
  provenance: { source: "direct", note: "teardowns" },
});

const dailyFixture = () => ({
  featureId: "daily-bonus",
  title: "Daily bonus",
  intent: [
    {
      behaviour: "return daily",
      framing: "gain",
      strength: "soft",
      kpi: ["retention"],
      lever: "goal-gradient",
    },
  ],
  adds: {
    faucets: [
      {
        id: "daily",
        currency: "@soft",
        amount: { value: 100, source: "genre-guide" },
        per: "day",
        role: "daily-grant",
      },
    ],
  },
});

const taxFixture = () => ({
  categories: {
    casual: { subcategories: { puzzle: { genres: { "match-3": {} } } } },
    casino: { genres: { slots: {} } },
  },
});

// Write a KB tree (+ an optional taxonomy file) under a fresh temp dir. Returns { dir, taxPath, cleanup }.
function writeKb({ genres = {}, features = {}, genreMap, taxonomy } = {}) {
  const root = makeTempDir("econ-kb-");
  const dir = join(root, "economy-kb");
  mkdirSync(join(dir, "genres"), { recursive: true });
  mkdirSync(join(dir, "features"), { recursive: true });
  for (const [name, data] of Object.entries(genres))
    writeFileSync(
      join(dir, "genres", `${name}.json`),
      typeof data === "string" ? data : JSON.stringify(data),
    );
  for (const [name, data] of Object.entries(features))
    writeFileSync(
      join(dir, "features", `${name}.json`),
      typeof data === "string" ? data : JSON.stringify(data),
    );
  if (genreMap) writeFileSync(join(dir, "genre-map.json"), JSON.stringify(genreMap));
  const taxPath = join(root, "taxonomy.json");
  if (taxonomy) writeFileSync(taxPath, JSON.stringify(taxonomy));
  return { root, dir, taxPath, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const goodKb = () => ({
  genres: { "casual-puzzle": genreFixture() },
  features: { energy: energyFixture(), "daily-bonus": dailyFixture() },
  genreMap: {
    "casual/puzzle": { archetype: "casual-puzzle", canonicalFeatures: ["energy", "daily-bonus"] },
    default: { archetype: "casual-puzzle", canonicalFeatures: ["daily-bonus"] },
  },
  taxonomy: taxFixture(),
});

// --- loadKb ------------------------------------------------------------------------------------
test("loadKb loads + validates a well-formed KB clean", () => {
  const kbf = writeKb(goodKb());
  const r = loadKb({ dir: kbf.dir, taxonomyPath: kbf.taxPath });
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  assert.equal(r.absent, false);
  assert.deepEqual(Object.keys(r.kb.genres), ["casual-puzzle"]);
  assert.deepEqual(Object.keys(r.kb.features).sort(), ["daily-bonus", "energy"]);
  assert.deepEqual(Object.keys(r.kb.genreMap).sort(), ["casual/puzzle", "default"]);
  kbf.cleanup();
});

test("an absent KB dir is ok + absent (offer semantics, not a failure)", () => {
  const r = loadKb({ dir: join(tmpdir(), "econ-kb-does-not-exist-xyz") });
  assert.equal(r.ok, true);
  assert.equal(r.absent, true);
  assert.ok(r.warnings.some((w) => w.includes("nothing to load")));
});

test("taxonomy absent -> fail-open warning, genre-map keys not errored", () => {
  const kbf = writeKb(goodKb());
  const r = loadKb({ dir: kbf.dir, taxonomyPath: join(kbf.root, "no-taxonomy.json") });
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => w.includes("fail-open")));
  assert.ok(!r.errors.some((e) => e.includes("taxonomy path")));
  kbf.cleanup();
});

test("a genre-map key that is not a taxonomy path is a hard error", () => {
  const kb = goodKb();
  kb.genreMap["not/a/real/path"] = {
    archetype: "casual-puzzle",
    canonicalFeatures: ["daily-bonus"],
  };
  const kbf = writeKb(kb);
  const r = loadKb({ dir: kbf.dir, taxonomyPath: kbf.taxPath });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('"not/a/real/path"') && e.includes("taxonomy path")));
  kbf.cleanup();
});

test("genre-map archetype / canonical feature that doesn't resolve is a hard error", () => {
  const kb = goodKb();
  kb.genreMap["casual/puzzle"] = { archetype: "ghost", canonicalFeatures: ["nope"] };
  const kbf = writeKb(kb);
  const r = loadKb({ dir: kbf.dir, taxonomyPath: kbf.taxPath });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('unknown archetype "ghost"')));
  assert.ok(r.errors.some((e) => e.includes('unknown feature "nope"')));
  kbf.cleanup();
});

test("invalid JSON in a KB file is reported, not thrown", () => {
  const kb = goodKb();
  const kbf = writeKb(kb);
  writeFileSync(join(kbf.dir, "features", "broken.json"), "{ not: json");
  const r = loadKb({ dir: kbf.dir, taxonomyPath: kbf.taxPath });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("invalid JSON")));
  kbf.cleanup();
});

test("a duplicate archetypeId across two genre files is an error", () => {
  const kb = goodKb();
  kb.genres.clone = genreFixture(); // same archetypeId "casual-puzzle" -> duplicate key
  const kbf = writeKb(kb);
  const r = loadKb({ dir: kbf.dir, taxonomyPath: kbf.taxPath });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("duplicate archetypeId")));
  kbf.cleanup();
});

// --- validateKb (pure schema-shape rules) ------------------------------------------------------
test("validateKb reports a feature schema violation with the file label", () => {
  const bad = energyFixture();
  bad.intent[0].framing = "sideways"; // not gain|loss|both
  const r = validateKb(
    { genres: {}, features: { energy: bad }, genreMap: {} },
    schema,
    taxFixture(),
  );
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.startsWith("features/energy:") && e.includes("sideways")));
});

test("validateKb enforces required feature intent + adds", () => {
  const noIntent = dailyFixture();
  delete noIntent.intent;
  const noAdds = dailyFixture();
  delete noAdds.adds;
  const r1 = validateKb({ genres: {}, features: { d: noIntent }, genreMap: {} }, schema, null);
  const r2 = validateKb({ genres: {}, features: { d: noAdds }, genreMap: {} }, schema, null);
  assert.ok(r1.errors.some((e) => e.includes('missing required "intent"')));
  assert.ok(r2.errors.some((e) => e.includes('missing required "adds"')));
  // taxonomy null -> fail-open warning surfaces even with no genre-map.
  assert.ok(r1.warnings.some((w) => w.includes("fail-open")));
});

test("validateKb rejects an unknown lever and an unexpected feature property", () => {
  const badLever = energyFixture();
  badLever.intent[0].lever = "mind-control";
  const extra = energyFixture();
  extra.surprise = true;
  const r1 = validateKb(
    { genres: {}, features: { e: badLever }, genreMap: {} },
    schema,
    taxFixture(),
  );
  const r2 = validateKb({ genres: {}, features: { e: extra }, genreMap: {} }, schema, taxFixture());
  assert.ok(r1.errors.some((e) => e.includes("mind-control")));
  assert.ok(r2.errors.some((e) => e.includes('unexpected property "surprise"')));
});

// --- v3 monetization layer: applicability spine fields -----------------------------------------
test("genreLayer.channelLean accepts the enum and rejects anything else; it is optional", () => {
  for (const lean of ["ads", "iap", "hybrid", "either"]) {
    const g = genreFixture();
    g.channelLean = lean;
    assert.deepEqual(
      validateKb({ genres: { g }, features: {}, genreMap: {} }, schema, taxFixture()).errors,
      [],
    );
  }
  const bad = genreFixture();
  bad.channelLean = "adsy";
  const r = validateKb({ genres: { g: bad }, features: {}, genreMap: {} }, schema, taxFixture());
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.startsWith("genres/g:") && e.includes("channelLean")));
  // absent channelLean already validates — the goodKb fixtures carry none.
});

test("featureLayer.appliesWhen accepts a levelModel guard; a bad enum value + unexpected prop are rejected", () => {
  const ok = energyFixture();
  ok.appliesWhen = { levelModel: ["moves", "objective"] };
  assert.deepEqual(
    validateKb({ genres: {}, features: { energy: ok }, genreMap: {} }, schema, taxFixture()).errors,
    [],
  );

  const badVal = energyFixture();
  badVal.appliesWhen = { levelModel: ["spins"] };
  assert.ok(
    validateKb(
      { genres: {}, features: { energy: badVal }, genreMap: {} },
      schema,
      taxFixture(),
    ).errors.some((e) => e.includes("not in enum")),
  );

  const badProp = energyFixture();
  badProp.appliesWhen = { levelModel: ["moves"], bogus: true };
  assert.ok(
    validateKb(
      { genres: {}, features: { energy: badProp }, genreMap: {} },
      schema,
      taxFixture(),
    ).errors.some((e) => e.includes('unexpected property "bogus"')),
  );
});

test("genre-map entry accepts an optional levelModel; a bad enum value is rejected with the map label", () => {
  const genres = { "casual-puzzle": genreFixture() };
  const features = { energy: energyFixture(), "daily-bonus": dailyFixture() };
  const okMap = {
    "casual/puzzle": {
      archetype: "casual-puzzle",
      canonicalFeatures: ["energy"],
      levelModel: "moves",
    },
  };
  assert.deepEqual(
    validateKb({ genres, features, genreMap: okMap }, schema, taxFixture()).errors,
    [],
  );

  const badMap = {
    "casual/puzzle": {
      archetype: "casual-puzzle",
      canonicalFeatures: ["energy"],
      levelModel: "spins",
    },
  };
  const r = validateKb({ genres, features, genreMap: badMap }, schema, taxFixture());
  assert.equal(r.ok, false);
  assert.ok(
    r.errors.some(
      (e) =>
        e.startsWith("genre-map.json:") && e.includes("levelModel") && e.includes("not in enum"),
    ),
  );
});

// --- the shipped genre ids (pd-gdk) ------------------------------------------------------------
test("genre ids validate from the shipped id list", () => {
  const shipped = JSON.parse(readFileSync(TAXONOMY_PATH, "utf8"));
  assert.match(TAXONOMY_PATH.replaceAll("\\", "/"), /\.playdreams\/genre-ids\.json$/);
  const bare = makeTempDir("econ-kb-nocache-");
  const t = loadTaxonomy(undefined, undefined, { root: bare });
  assert.ok(Array.isArray(t.ids) && t.ids.length > 0, "the {ids} shape");
  assert.equal(t.categories, undefined);
  assert.equal(t.source, "shipped");
  assert.equal(t.contentVersion, shipped.contentVersion);
  assert.ok(shipped.ids.includes("casual/puzzle/match-3"));
  assert.equal(taxonomyHasPath(t, "casual/puzzle/match-3"), true);
  assert.equal(taxonomyHasPath(t, "casual/puzzle"), true);
  assert.equal(taxonomyHasPath(t, "default"), true);
  assert.equal(taxonomyHasPath(t, "casual/puzzle/not-a-genre"), false);
  assert.deepEqual(taxonomyIds(t), shipped.ids);
  // the old {categories} shape still works
  assert.equal(taxonomyHasPath(taxFixture(), "casual/puzzle/match-3"), true);
  assert.equal(taxonomyHasPath(taxFixture(), "casual/puzzle/nope"), false);
  assert.ok(taxonomyIds(taxFixture()).includes("casino/slots"));

  // a newer cache with a different version wins; an older one does not
  const root = makeTempDir("econ-kb-cache-");
  const dir = join(root, ".playdreams", ".cache", "pd-gdk");
  mkdirSync(dir, { recursive: true });
  const cache = (fetchedAt) =>
    writeFileSync(
      join(dir, "catalogue.json"),
      JSON.stringify({ contentVersion: "v-next", fetchedAt, genres: [], ids: ["casual", "x/y"] }),
    );
  cache(new Date(Date.now() + 60000).toISOString());
  const fromCache = loadTaxonomy(undefined, undefined, { root });
  assert.equal(fromCache.source, "cache");
  assert.equal(taxonomyHasPath(fromCache, "x/y"), true);
  cache("2000-01-01T00:00:00.000Z");
  assert.equal(loadTaxonomy(undefined, undefined, { root }).source, "shipped");
});

test("cache missing and network down at the first economy-kb run: the shipped ids validate, labelled", () => {
  const bare = makeTempDir("econ-kb-offline-");
  mkdirSync(join(bare, ".playdreams"), { recursive: true });
  const env = spawnEnvForTests({
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    PLAYDREAMS_PD_GDK_URL: "http://127.0.0.1:9/mcp",
    PLAYDREAMS_MCP_TOKEN_FILE: join(bare, "auth", "pd-key.json"),
  });
  const cli = fileURLToPath(new URL("./economy-kb.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [cli, "--root", bare], {
    windowsHide: true,
    env,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.ok(out.counts.genreMapKeys > 0, "validation ran over the real genre-map");
  assert.match(out.taxonomySource, /^shipped genre-ids\.json /);
  assert.match(out.catalogue, /^unavailable/);
  assert.ok(!out.warnings.some((w) => w.includes("absent")));
});
