import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  bakedCategories,
  bakeSurface,
  CATALOG_DIR,
  FORMAT_VERSION,
  loadCatalog,
  loadCatalogEntry,
  PROCEDURAL_BAKE_METHOD,
} from "./jen-bake-surfaces.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { decodePng } from "./png-codec.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "jen-bake-surfaces.mjs");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const tmp = () => makeTempDir("pd-bake-");

// --- catalog ---------------------------------------------------------------------

test("the shipped catalog is the three MVP surfaces and every entry loads", () => {
  const cat = loadCatalog();
  assert.deepEqual(
    cat.map((e) => e.id).sort(),
    ["ground", "masonry", "metal"],
    "MVP scope is three surfaces — expanding the catalog is a deliberate decision, not a drift",
  );
  for (const e of cat) {
    assert.ok(e.program && e.doc, `${e.id} needs a program and a doc line`);
    assert.ok(e.bake.size >= 256 && e.bake.worldSizeM > 0 && e.bake.reliefM > 0);
  }
});

test("loadCatalogEntry rejects a malformed entry rather than baking nonsense", () => {
  const dir = tmp();
  const write = (o) => {
    const p = join(dir, "x.json");
    writeFileSync(p, JSON.stringify(o));
    return p;
  };
  const ok = {
    id: "x",
    program: "ground",
    bake: { size: 512, worldSizeM: 1, reliefM: 0.01, seed: 1 },
  };
  assert.doesNotThrow(() => loadCatalogEntry(write(ok)));
  assert.throws(() => loadCatalogEntry(write({ ...ok, id: undefined })), /missing "id"/);
  assert.throws(() => loadCatalogEntry(write({ ...ok, program: "lava" })), /is not one of/);
  assert.throws(
    () => loadCatalogEntry(write({ ...ok, bake: { ...ok.bake, reliefM: "deep" } })),
    /bake\.reliefM must be a number/,
  );
  assert.throws(
    () => loadCatalogEntry(write({ ...ok, bake: { ...ok.bake, size: 500 } })),
    /power of two/,
  );
});

// --- determinism -------------------------------------------------------------------

test("the same seed bakes byte-identical PNGs; a different seed does not", () => {
  const entry = loadCatalogEntry(join(CATALOG_DIR, "ground.json"));
  const a = bakeSurface(entry, { size: 256, seed: 4242 });
  const b = bakeSurface(entry, { size: 256, seed: 4242 });
  const c = bakeSurface(entry, { size: 256, seed: 4243 });
  for (const k of ["albedo", "normal", "orm"]) {
    assert.equal(sha(a.png[k]), sha(b.png[k]), `${k} must be byte-identical on the same seed`);
    assert.notEqual(sha(a.png[k]), sha(c.png[k]), `${k} must change with the seed`);
    assert.equal(a.sidecar.pixelSha256[k], b.sidecar.pixelSha256[k]);
    assert.notEqual(a.sidecar.pixelSha256[k], c.sidecar.pixelSha256[k]);
  }
});

test("every surface is deterministic, not just the one", () => {
  for (const entry of loadCatalog()) {
    const size = 256;
    let a;
    try {
      a = bakeSurface(entry, { size });
    } catch (e) {
      // A surface whose structure needs more texels than 128 is allowed to refuse — that
      // guard is tested elsewhere; determinism is still asserted at its own size.
      assert.match(e.message, /finest structural feature/);
      a = bakeSurface(entry, {});
      const b = bakeSurface(entry, {});
      assert.equal(sha(a.png.albedo), sha(b.png.albedo), entry.id);
      continue;
    }
    assert.equal(sha(a.png.albedo), sha(bakeSurface(entry, { size }).png.albedo), entry.id);
  }
});

// --- output contract ------------------------------------------------------------------

test("the sidecar states the full output contract", () => {
  const { sidecar } = bakeSurface(loadCatalogEntry(join(CATALOG_DIR, "metal.json")), { size: 256 });
  assert.equal(sidecar.formatVersion, FORMAT_VERSION);
  assert.equal(sidecar.surface, "metal");
  assert.equal(sidecar.evaluator.kind, "cpu");
  assert.equal(sidecar.maps.albedo.colorSpace, "srgb");
  assert.equal(sidecar.maps.normal.colorSpace, "linear");
  assert.equal(sidecar.maps.orm.colorSpace, "linear");
  assert.deepEqual(sidecar.maps.orm.channels, {
    r: "occlusion",
    g: "roughness",
    b: "metallic",
  });
  assert.match(sidecar.maps.normal.convention, /OpenGL/);
  // The import presets must be the ones jen-import-presets.mjs actually routes by suffix.
  assert.equal(sidecar.maps.normal.importPreset, "pbr_normal");
  assert.equal(sidecar.maps.orm.importPreset, "pbr_linear");
  assert.equal(sidecar.params.rivetGrid, 3);
});

test("the _orm suffix routes to the linear import preset", async () => {
  // The bake's ORM map is named <surface>_orm.png; if the importer does not know that
  // suffix it lands with sRGB flags and every roughness value is wrong.
  const { classifyAsset } = await import("./jen-import-presets.mjs");
  const { sidecar } = bakeSurface(loadCatalogEntry(join(CATALOG_DIR, "metal.json")), { size: 256 });
  // Every preset the sidecar advertises must be the one the importer actually picks from the
  // file NAME. A sidecar that says one thing while the suffix table does another is worse
  // than no sidecar: it documents a wrong import as if it were the contract.
  for (const m of Object.values(sidecar.maps))
    assert.equal(classifyAsset(`art/surfaces/${m.file}`), m.importPreset, m.file);
});

// --- product model ----------------------------------------------------------------------

test("bakedCategories reads both assetMapping shapes and only the bake method", () => {
  assert.equal(PROCEDURAL_BAKE_METHOD, "procedural-bake");
  const obj = {
    environment: { method: "procedural-bake", source: "generated" },
    characters: { method: "genai", source: "genai" },
    ui: { source: "asset-bank" },
  };
  assert.deepEqual(bakedCategories(obj), ["environment"]);
  const arr = [
    { asset: "ground_tile", method: "procedural-bake" },
    { asset: "hero", method: "genai" },
  ];
  assert.deepEqual(bakedCategories(arr), ["ground_tile"]);
  assert.deepEqual(bakedCategories(undefined), []);
  assert.deepEqual(bakedCategories(null), []);
});

// --- CLI -----------------------------------------------------------------------------------

test("the CLI bakes a set, writes a sidecar, and self-validates", () => {
  const out = tmp();
  const stdout = execFileSync(process.execPath, [CLI, "--surface", "ground", "--out", out], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.match(stdout, /\[V\] ground: 512x512 seed 1337/);
  assert.match(stdout, /\[V\] validation passed/);
  assert.deepEqual(readdirSync(out).sort(), [
    "ground.bake.json",
    "ground_albedo.png",
    "ground_normal.png",
    "ground_orm.png",
  ]);
  const png = decodePng(readFileSync(join(out, "ground_normal.png")));
  assert.equal(png.width, 512);
  assert.equal(png.height, 512);
  const sc = JSON.parse(readFileSync(join(out, "ground.bake.json"), "utf8"));
  assert.equal(sc.pixelSha256.normal.length, 64);
});

test("the CLI fails loudly on an unknown flag or an unknown surface", () => {
  const run = (args) => {
    try {
      execFileSync(process.execPath, [CLI, ...args], {
        windowsHide: true,
        encoding: "utf8",
        stdio: "pipe",
      });
      return { code: 0, err: "" };
    } catch (e) {
      return { code: e.status, err: String(e.stderr) };
    }
  };
  const bad = run(["--all", "--sze", "64"]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /unknown flag/);
  const missing = run(["--surface", "lava"]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /no surface "lava"/);
  const noArgs = run([]);
  assert.equal(noArgs.code, 1);
  assert.match(noArgs.err, /usage:/);
});

test("--list prints the catalog without writing anything", () => {
  const stdout = execFileSync(process.execPath, [CLI, "--list"], {
    windowsHide: true,
    encoding: "utf8",
  });
  for (const id of ["ground", "masonry", "metal"])
    assert.match(stdout, new RegExp(`^${id}\\s`, "m"));
});
