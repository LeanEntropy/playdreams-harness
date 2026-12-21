import assert from "node:assert/strict";
import nodeFs, { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { canonicalModel } from "./economy-compose.mjs";
import { loadKb } from "./economy-kb.mjs";
import { buildPreset, buildPresets, PRESET_SOURCES } from "./economy-kb-build.mjs";
import { loadPreset } from "./economy-preset.mjs";
import { ECONOMY_SCHEMA, validateEconomyModel } from "./economy-validate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const kb = loadKb().kb;
const schema = JSON.parse(nodeFs.readFileSync(ECONOMY_SCHEMA, "utf8"));

test("--check: every committed preset is in sync with the KB compose (no drift)", () => {
  const out = buildPresets({ write: false, kb, schema });
  assert.equal(
    out.ok,
    true,
    `drift: ${out.results
      .filter((r) => r.drift)
      .map((r) => r.preset)
      .join(", ")}`,
  );
  assert.equal(out.results.length, 6);
});

// Golden guard (§5): a levelModel on a preset-source key would stamp progression.levelModel into the
// composed output — canonicalModel keeps progression, so the golden preset would drift. Fail-closed
// against a future data pass adding one; only non-preset keys (casual/puzzle/match-3) may carry it.
test("golden guard: no preset-source genre-map key carries levelModel", () => {
  for (const src of PRESET_SOURCES)
    assert.equal(
      kb.genreMap[src.genre]?.levelModel,
      undefined,
      `${src.genre}: levelModel must stay absent or the ${src.preset} golden drifts`,
    );
});

test("buildPreset stamps meta.generatedFrom and the regenerated model validates clean", () => {
  for (const src of PRESET_SOURCES) {
    const model = buildPreset(src, kb, schema);
    assert.equal(model.meta.generatedFrom, "economy-kb");
    assert.equal(model.meta.genreId, src.genre);
    if (src.archetype) assert.equal(model.meta.archetype, src.archetype);
    const v = validateEconomyModel(model, schema);
    assert.deepEqual(v.errors, [], `${src.preset}: errors`);
    assert.deepEqual(v.warnings, [], `${src.preset}: warnings`);
  }
});

test("write mode: regenerated files canonical-match the committed presets", () => {
  const dir = makeTempDir("econ-kb-build-");
  const out = buildPresets({ write: true, dir, kb, schema });
  assert.equal(out.ok, true);
  assert.deepEqual(readdirSync(dir).sort(), PRESET_SOURCES.map((s) => `${s.preset}.json`).sort());
  for (const src of PRESET_SOURCES) {
    const regenerated = JSON.parse(readFileSync(join(dir, `${src.preset}.json`), "utf8"));
    assert.deepEqual(
      canonicalModel(regenerated),
      canonicalModel(loadPreset({ genre: src.preset })),
      `${src.preset}: regenerated matches committed`,
    );
  }
  rmSync(dir, { recursive: true, force: true });
});

// B13: the premium/demo archetype is a business model, not a taxonomy genre — it composes through an
// explicit archetype on its preset source, and every benchmark it carries is an honest assumption
// (no recorded guide/MCP lookup backs it).
test("premium-demo: preset composes from its archetype with a one-time content unlock", () => {
  const src = PRESET_SOURCES.find((s) => s.preset === "premium-demo");
  assert.ok(src, "premium-demo preset source registered");
  const model = buildPreset(src, kb, schema);
  assert.equal(model.meta.archetype, "premium-demo");
  const pack = model.monetization.iapCatalog.find((p) => p.id === "full-game");
  assert.equal(pack.oneTime, true);
  assert.deepEqual(pack.grants, []);
  assert.equal(kb.genreMap[src.genre], undefined, "no taxonomy key routes to it");
});

test("premium-demo: every benchmark-shaped value is source: assumption", () => {
  const sources = [];
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (x && typeof x === "object") {
      if ("value" in x && "source" in x) sources.push(x.source);
      for (const v of Object.values(x)) walk(v);
    }
  };
  walk(kb.genres["premium-demo"]);
  assert.ok(sources.length >= 10);
  assert.deepEqual([...new Set(sources)], ["assumption"]);
  for (const t of kb.genres["premium-demo"].base.progression.tiers)
    assert.equal(t.minutesPerAttempt.source, "assumption");
  // Faucet/drain amounts are benchmarkOrSchedule in the schema, so they carry provenance too.
  const { faucets, drains } = kb.genres["premium-demo"].base;
  for (const x of [...faucets, ...drains]) assert.equal(x.amount?.source, "assumption", x.id);
});
