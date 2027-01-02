import assert from "node:assert/strict";
import nodeFs, { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { applyPreset, listPresets, loadPreset, PRESETS_DIR } from "./economy-preset.mjs";
import { ECONOMY_SCHEMA, validateEconomyModel } from "./economy-validate.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ECONOMY_MODEL } from "./paths.mjs";
import { solvencyVerdict } from "./solvency-sim.mjs";

const GENRES = [
  "casino-slots",
  "casual-puzzle",
  "hyper-casual",
  "idle-incremental",
  "midcore-rpg",
  "premium-demo",
];
// premium-demo carries no recorded guide lookup — every benchmark is an honest `assumption`.
const ASSUMPTION_ONLY = new Set(["premium-demo"]);
const schema = JSON.parse(nodeFs.readFileSync(ECONOMY_SCHEMA, "utf8"));

test("listPresets: the genre packs, sorted, with a summary shape", () => {
  const rows = listPresets();
  assert.deepEqual(
    rows.map((p) => p.id),
    GENRES,
  );
  for (const p of rows) {
    assert.ok(p.currencies.length >= 1, `${p.id}: currencies`);
    assert.ok(p.segments.includes("f2p"), `${p.id}: an f2p segment exists`);
    assert.ok(nodeFs.existsSync(p.file));
  }
});

test("every preset validates clean: zero errors AND zero provenance warnings", () => {
  for (const g of GENRES) {
    const v = validateEconomyModel(loadPreset({ genre: g }), schema);
    assert.deepEqual(v.errors, [], `${g}: errors`);
    assert.deepEqual(v.warnings, [], `${g}: warnings (every benchmark must carry provenance)`);
  }
});

test("every preset starts SOLVENT at base and is genre-guide sourced", () => {
  for (const g of GENRES) {
    const r = solvencyVerdict(loadPreset({ genre: g }));
    assert.equal(r.verdict, "solvent", `${g}: ${JSON.stringify(r.findings[0] ?? null)}`);
    if (ASSUMPTION_ONLY.has(g))
      assert.equal(r.provenance["genre-guide"] ?? 0, 0, `${g}: no unbacked genre-guide stamps`);
    else assert.ok(r.provenance["genre-guide"] > 0, `${g}: genre-guide provenance present`);
    assert.deepEqual(r.provenance.unlabeled, [], `${g}: no unlabeled benchmarks`);
  }
});

test("apply: seeds economy-model.json; refuses to overwrite without --force (Civi single-writer)", () => {
  const root = makeTempDir("econ-preset-");
  const first = applyPreset({ genre: "casual-puzzle", root });
  assert.equal(first.ok, true);
  assert.equal(first.path, join(root, ECONOMY_MODEL));
  assert.match(first.next, /economy-review/);
  const model = JSON.parse(readFileSync(first.path, "utf8"));
  assert.equal(model.version, 2);
  const second = applyPreset({ genre: "hyper-casual", root });
  assert.equal(second.ok, false);
  assert.match(second.errors[0], /--force/);
  assert.equal(JSON.parse(readFileSync(first.path, "utf8")).currencies.length, 2, "untouched");
  const forced = applyPreset({ genre: "hyper-casual", root, force: true });
  assert.equal(forced.ok, true);
  assert.equal(JSON.parse(readFileSync(first.path, "utf8")).currencies.length, 1);
  rmSync(root, { recursive: true, force: true });
});

test("apply: --out override and unknown-genre error naming what exists", () => {
  const root = makeTempDir("econ-preset-out-");
  const out = join(root, "draft-model.json");
  assert.equal(applyPreset({ genre: "midcore-rpg", root, out }).ok, true);
  assert.ok(nodeFs.existsSync(out));
  const bad = applyPreset({ genre: "tower-defense", root });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /casual-puzzle/);
  rmSync(root, { recursive: true, force: true });
});

test("PRESETS_DIR resolves relative to the scripts dir (works from any cwd)", () => {
  assert.ok(PRESETS_DIR.replace(/\\/g, "/").endsWith(".playdreams/economy-presets"));
});

test("apply: a taxonomy-shaped genre id (contains '/') composes from the KB", () => {
  const root = makeTempDir("econ-preset-tax-");
  const r = applyPreset({ genre: "casual/puzzle", root });
  assert.equal(r.ok, true);
  const composed = JSON.parse(readFileSync(join(root, ECONOMY_MODEL), "utf8"));
  assert.equal(composed.meta.genreId, "casual/puzzle");
  assert.equal(composed.meta.archetype, "casual-puzzle");
  // the composed model reconstructs the committed casual-puzzle preset (ignoring bookkeeping).
  const canon = (m) => {
    const c = structuredClone(m);
    delete c.meta;
    delete c.version;
    const sort = (a) => (a ?? []).slice().sort((x, y) => (x.id < y.id ? -1 : 1));
    for (const k of ["currencies", "faucets", "drains", "segments"]) c[k] = sort(c[k]);
    if (c.monetization?.iapCatalog) c.monetization.iapCatalog = sort(c.monetization.iapCatalog);
    return c;
  };
  assert.deepEqual(canon(composed), canon(loadPreset({ genre: "casual-puzzle" })));
  rmSync(root, { recursive: true, force: true });
});

test("apply: a bare unknown id still errors on the preset path (no compose delegation)", () => {
  const root = makeTempDir("econ-preset-bare-");
  const bad = applyPreset({ genre: "tower-defense", root });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0], /unknown preset/);
  rmSync(root, { recursive: true, force: true });
});
