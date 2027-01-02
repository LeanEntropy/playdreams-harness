#!/usr/bin/env node
// economy-kb-build — regenerate the genre starter presets from the economy KB (the composer is
// their single source of truth), mirroring the harness's canonical->generated pattern
// (projection-build). Default run rewrites each .playdreams/economy-presets/<archetype>.json as
// compose(<taxonomy key>, <its canonical features>) stamped meta.generatedFrom = "economy-kb"; a
// `--check` mode reports drift (order-insensitive, ignoring the meta/version bookkeeping) like
// projection-build.mjs --check without touching disk. ADVISORY: the presets stay Civi-tunable seeds.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { canonicalModel, composeModel } from "./economy-compose.mjs";
import { loadKb, resolveGenre } from "./economy-kb.mjs";
import { PRESETS_DIR } from "./economy-preset.mjs";

// preset file (named by archetype) <- the taxonomy genre-map key whose canonical feature set the
// data pass authored the preset from. Each pair is a golden fixture: compose(genre) === preset.
export const PRESET_SOURCES = [
  { preset: "casual-puzzle", genre: "casual/puzzle" },
  { preset: "hyper-casual", genre: "casual/hyper-casual" },
  { preset: "idle-incremental", genre: "casual/simulation/idler" },
  { preset: "casino-slots", genre: "casino" },
  { preset: "midcore-rpg", genre: "mid-core" },
  // A business model, not a taxonomy genre (premium game + free demo + one-time full-game unlock):
  // no genre-map key routes to it, so the source names its archetype + features explicitly.
  { preset: "premium-demo", genre: "premium-demo", archetype: "premium-demo", features: [] },
];

// A source with an explicit archetype composes through a KB view whose genre-map maps its (non-
// taxonomy) genre id to that archetype — compose stays genre-driven, the shipped genre-map untouched.
function kbFor(src, kb) {
  if (!src.archetype) return kb;
  const entry = { archetype: src.archetype, canonicalFeatures: src.features ?? [] };
  return { ...kb, genreMap: { ...kb.genreMap, [src.genre]: entry } };
}

// Compose one preset from the KB, stamped as KB-generated. Pure: returns the model, writes nothing.
export function buildPreset(src, kb, schema) {
  const view = kbFor(src, kb);
  const { model } = composeModel({
    genreId: src.genre,
    featureIds: resolveGenre({ genreId: src.genre, kb: view }).canonicalFeatures,
    kb: view,
    schema,
  });
  model.meta = { ...model.meta, generatedFrom: "economy-kb" };
  return model;
}

// Regenerate every preset. `write:false` (default of `check`) compares against disk instead. Returns
// { ok, results:[{ preset, genre, drift, wrote }] } — ok:false means real drift in `--check`.
export function buildPresets({
  write = true,
  fsLike = nodeFs,
  dir = PRESETS_DIR,
  kb,
  schema,
} = {}) {
  const results = [];
  for (const src of PRESET_SOURCES) {
    const model = buildPreset(src, kb, schema);
    const file = join(dir, `${src.preset}.json`);
    let drift = false;
    if (!write) {
      const existing = fsLike.existsSync(file)
        ? JSON.parse(fsLike.readFileSync(file, "utf8"))
        : null;
      drift =
        existing === null ||
        JSON.stringify(canonicalModel(model)) !== JSON.stringify(canonicalModel(existing));
    } else {
      fsLike.mkdirSync(dirname(file), { recursive: true });
      fsLike.writeFileSync(file, `${JSON.stringify(model, null, 2)}\n`);
    }
    results.push({ preset: src.preset, genre: src.genre, drift, wrote: write });
  }
  return { ok: results.every((r) => !r.drift), results };
}

// CLI: node economy-kb-build.mjs [--check]
// default: rewrite every preset from the KB. --check: report drift only, exit 0 in sync / 1 drift.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const check = process.argv.includes("--check");
  const kbRes = loadKb();
  if (!kbRes.ok) {
    console.error(`economy KB failed to load:\n  ${kbRes.errors.join("\n  ")}`);
    process.exit(1);
  }
  let out;
  try {
    out = buildPresets({ write: !check, kb: kbRes.kb });
  } catch (e) {
    console.error(`[kb-build] ${e.message}`);
    process.exit(1);
  }
  for (const r of out.results)
    console.log(
      check
        ? `${r.drift ? "DRIFT" : "ok   "}  ${r.preset}  <- compose(${r.genre})`
        : `wrote ${r.preset}.json  <- compose(${r.genre})`,
    );
  if (check && !out.ok)
    console.log(
      "\npresets drift from the KB — run `node .playdreams/scripts/economy-kb-build.mjs` to regenerate.",
    );
  process.exit(check ? (out.ok ? 0 : 1) : 0);
}
