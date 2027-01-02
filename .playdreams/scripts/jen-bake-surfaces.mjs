#!/usr/bin/env node
// jen-bake-surfaces — offline, seeded, deterministic PBR texture bake. Jen's tooling.
//
// Emits, per surface, the matched set Godot / three.js / Unity sample directly:
//   <surface>_albedo.png   sRGB   RGB8   base colour
//   <surface>_normal.png   linear RGB8   tangent-space normal, OpenGL (+Y up)
//   <surface>_orm.png      linear RGB8   R = occlusion, G = roughness, B = metallic
//   <surface>.bake.json           the machine-readable output contract + provenance
//
// WHY CPU, NOT GPU (the one design decision worth stating up front). The upstream forge
// this is modelled on evaluates its surface function on the GPU and reads the pixels back.
// A GPU bake is reproducible on ONE machine: float precision, rasterization rules and
// driver fast-math differ by vendor and driver version, so the same seed yields different
// bytes elsewhere and the seed guarantee silently becomes a local one. This evaluator is
// pure JS float64 with a frozen sRGB table and NO transcendentals in the field functions,
// so the same seed yields the same pixels anywhere Node runs — including CI, with no
// browser, no WebGL context, and no new dependency.
//
//   node jen-bake-surfaces.mjs --all --out art/surfaces
//   node jen-bake-surfaces.mjs --surface ground --seed 99 --size 1024 --out <dir>
//
// PRODUCT MODEL: this is NOT a fourth global art source. It is a per-category production
// METHOD — `assetMapping.<category>.method = "procedural-bake"` in art-direction.json —
// so a project bakes its ground and walls, generates its characters, and buys its UI.
import "./lib/script-run.mjs";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  albedoRgba,
  cavityAo,
  evaluateSurface,
  heightToNormal,
  normalRgba,
  ormRgba,
  pixelHash,
  toPng,
} from "./surface-maps.mjs";
import { featureTexels, MIN_FEATURE_TEXELS, PROGRAM_IDS } from "./surface-programs.mjs";
import { surfacesIn, validateSurfaceSet } from "./surface-validate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const CATALOG_DIR = join(HERE, "..", "art-surfaces");
export const DEFAULT_OUT = join("art", "surfaces");

// The value `assetMapping.<category>.method` carries when a category is produced by this
// tool. Exported so the art-direction validator and the bake-usage metric agree on it.
export const PROCEDURAL_BAKE_METHOD = "procedural-bake";

// Categories in an art direction routed to the bake. `assetMapping` is polymorphic in the
// wild (object of category->entry, or array of {asset, method}); both forms are handled.
export function bakedCategories(assetMapping) {
  const entries = Array.isArray(assetMapping)
    ? assetMapping.map((v) => [v?.asset ?? v?.category, v])
    : Object.entries(assetMapping ?? {});
  return entries
    .filter(([k, v]) => k && v && typeof v === "object" && v.method === PROCEDURAL_BAKE_METHOD)
    .map(([k]) => k);
}

// --- catalog -------------------------------------------------------------------

const REQUIRED_BAKE = ["size", "worldSizeM", "reliefM", "seed"];

export function loadCatalogEntry(file) {
  const entry = JSON.parse(readFileSync(file, "utf8"));
  if (!entry.id) throw new Error(`${file}: missing "id"`);
  if (!PROGRAM_IDS.includes(entry.program))
    throw new Error(`${file}: program "${entry.program}" is not one of ${PROGRAM_IDS.join(", ")}`);
  for (const k of REQUIRED_BAKE)
    if (typeof entry.bake?.[k] !== "number") throw new Error(`${file}: bake.${k} must be a number`);
  if ((entry.bake.size & (entry.bake.size - 1)) !== 0)
    throw new Error(`${file}: bake.size ${entry.bake.size} must be a power of two (mip chain)`);
  return entry;
}

export function loadCatalog(dir = CATALOG_DIR) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => loadCatalogEntry(join(dir, f)));
}

// --- bake ----------------------------------------------------------------------

export const FORMAT_VERSION = 1;

// Pure: catalog entry (+ overrides) -> the three PNG buffers and the sidecar record.
// No filesystem access, so a test bakes at 64px in milliseconds.
export function bakeSurface(entry, { size, seed } = {}) {
  const px = size ?? entry.bake.size;
  const sd = seed ?? entry.bake.seed;
  const ft = featureTexels(entry.program, entry.params, px);
  if (ft < MIN_FEATURE_TEXELS)
    throw new Error(
      `${entry.id}: bake size ${px} puts this surface's finest structural feature on ${ft.toFixed(2)} texels ` +
        `(needs >= ${MIN_FEATURE_TEXELS}). It would alias into a seam. Raise --size or widen the feature.`,
    );
  const { albedo, height, rough, metal, aoBase, params } = evaluateSurface({
    program: entry.program,
    params: entry.params,
    size: px,
    seed: sd,
  });
  const nrm = heightToNormal(height, px, {
    reliefM: entry.bake.reliefM,
    worldSizeM: entry.bake.worldSizeM,
  });
  const cav = cavityAo(height, px);
  const ao = new Float64Array(px * px);
  for (let i = 0; i < ao.length; i++) ao[i] = cav[i] * aoBase[i];

  const rgba = {
    albedo: albedoRgba(albedo, px),
    normal: normalRgba(nrm, px),
    orm: ormRgba(ao, rough, metal, px),
  };
  const png = {
    albedo: toPng(rgba.albedo, px),
    normal: toPng(rgba.normal, px),
    orm: toPng(rgba.orm, px),
  };
  const sidecar = {
    formatVersion: FORMAT_VERSION,
    surface: entry.id,
    program: entry.program,
    doc: entry.doc ?? null,
    category: entry.category ?? null,
    seed: sd,
    size: px,
    worldSizeM: entry.bake.worldSizeM,
    reliefM: entry.bake.reliefM,
    tiling: "seamless — exactly periodic on the unit square (u=0 and u=1 sample one lattice)",
    evaluator: { kind: "cpu", runtime: "node", transcendentalsInField: false },
    maps: {
      albedo: {
        file: `${entry.id}_albedo.png`,
        colorSpace: "srgb",
        channels: { r: "base colour R", g: "base colour G", b: "base colour B" },
        importPreset: "pbr_albedo_tileable",
      },
      normal: {
        file: `${entry.id}_normal.png`,
        colorSpace: "linear",
        channels: { r: "tangent X", g: "tangent Y", b: "tangent Z" },
        convention: "tangent-space, OpenGL (+Y up / green-up), Z always > 0",
        importPreset: "pbr_normal",
      },
      orm: {
        file: `${entry.id}_orm.png`,
        colorSpace: "linear",
        channels: { r: "occlusion", g: "roughness", b: "metallic" },
        importPreset: "pbr_linear",
      },
    },
    // Portable determinism token: a hash of the PIXELS, not of the PNG container. Two
    // machines agreeing here produced the same texture whatever their zlib emitted.
    pixelSha256: {
      albedo: pixelHash(rgba.albedo),
      normal: pixelHash(rgba.normal),
      orm: pixelHash(rgba.orm),
    },
    params,
  };
  return { png, sidecar };
}

function writeSet(outDir, entry, baked) {
  mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const [k, buf] of Object.entries(baked.png)) {
    const p = join(outDir, `${entry.id}_${k}.png`);
    writeFileSync(p, buf);
    written.push(p);
  }
  const sc = join(outDir, `${entry.id}.bake.json`);
  writeFileSync(sc, `${JSON.stringify(baked.sidecar, null, 2)}\n`);
  written.push(sc);
  return written;
}

// --- CLI -------------------------------------------------------------------------

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const known = new Set(["--all", "--surface", "--seed", "--size", "--out", "--catalog", "--list"]);
  const bad = argv.filter((a) => a.startsWith("--") && !known.has(a));
  if (bad.length) {
    console.error(`[X] unknown flag(s): ${bad.join(", ")}`);
    process.exit(1);
  }
  const catalog = loadCatalog(flag("catalog") ?? CATALOG_DIR);
  if (argv.includes("--list")) {
    for (const e of catalog) console.log(`${e.id.padEnd(10)} ${e.program.padEnd(10)} ${e.doc}`);
    process.exit(0);
  }
  const only = flag("surface");
  if (!only && !argv.includes("--all")) {
    console.error(
      "usage: node jen-bake-surfaces.mjs (--all | --surface <id>) [--seed N] [--size N] [--out <dir>]\n" +
        `       surfaces: ${catalog.map((e) => e.id).join(", ")}`,
    );
    process.exit(1);
  }
  const chosen = only ? catalog.filter((e) => e.id === only) : catalog;
  if (!chosen.length) {
    console.error(`[X] no surface "${only}" in the catalog`);
    process.exit(1);
  }
  const outDir = resolve(flag("out") ?? DEFAULT_OUT);
  const size = flag("size") ? Number(flag("size")) : undefined;
  const seed = flag("seed") ? Number(flag("seed")) : undefined;
  for (const e of chosen) {
    const t0 = Date.now();
    const baked = bakeSurface(e, { size, seed });
    for (const p of writeSet(outDir, e, baked)) console.log(p);
    console.log(
      `[V] ${e.id}: ${baked.sidecar.size}x${baked.sidecar.size} seed ${baked.sidecar.seed} in ${Date.now() - t0}ms`,
    );
  }
  // The bake validates its own output — a set that fails the seam/normal/ORM checks is
  // never handed on as if it were fine.
  let ok = true;
  for (const id of surfacesIn(outDir).filter((s) => chosen.some((e) => e.id === s))) {
    const r = validateSurfaceSet(outDir, id);
    ok = ok && r.ok;
    if (!r.ok)
      console.error(`[X] ${id} failed validation — run surface-validate.mjs --dir ${outDir}`);
  }
  console.log(ok ? "[V] validation passed" : "[X] validation failed");
  process.exit(ok ? 0 : 1);
}
