#!/usr/bin/env node
// economy-kb — load + validate the economy Knowledge Base (genre layer, feature layer, genre-map)
// and resolve a genre_id to its archetype + canonical features, plus the param/role precedence the
// composer (W2-3, economy-compose.mjs) merges with. Pure injectable core + entrypoint guard;
// deps-free (reuses the draft-07-subset validateNode from vfx-validate.mjs). The KB DATA is authored
// by a later Fable pass — this module is the loader/validator/resolver that data is read through.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateNode } from "./vfx-validate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const KB_DIR = join(HERE, "..", "economy-kb");
export const KB_SCHEMA = join(HERE, "..", "ui-schemas", "economy-kb-schema.json");

import {
  loadTaxonomy,
  TAXONOMY_PATH,
  taxonomyHasPath,
  taxonomySource,
} from "./economy-kb-taxonomy.mjs";

export {
  loadTaxonomy,
  resolveTaxonomyId,
  TAXONOMY_PATH,
  taxonomyHasPath,
  taxonomyIds,
  taxonomySource,
} from "./economy-kb-taxonomy.mjs";

// -- prefix / taxonomy helpers ------------------------------------------------------------------

// Longest slash-prefix of `id` present in `keys` (casual/puzzle/match-3 -> casual/puzzle -> casual).
// Returns the matched key or undefined. No implicit "default" — callers add that fallback themselves.
export function longestPrefix(id, keys) {
  const set = new Set(keys);
  const parts = String(id ?? "").split("/");
  for (let n = parts.length; n >= 1; n--) {
    const p = parts.slice(0, n).join("/");
    if (set.has(p)) return p;
  }
  return undefined;
}

// -- resolution ---------------------------------------------------------------------------------

// Resolve a genre_id to its archetype + canonical feature list via a longest-prefix walk over the
// genre-map, falling back to the map's "default" key. matchedKey is the key that resolved (undefined
// when the map has neither a prefix nor a default); matchedKey === "default" signals a genre-map miss
// worth an insight log (W2-3 does that). levelModel is the matched entry's default level model (v3
// monetization layer) or undefined — the composer reads it for progression.levelModel + the
// applicability filter (precedence: --level-model flag > this default > absent). Additive: existing
// callers ignore the extra field.
export function resolveGenre({ genreId, kb } = {}) {
  const map = kb?.genreMap ?? {};
  const key = longestPrefix(genreId, Object.keys(map)) ?? (map.default ? "default" : undefined);
  const entry = key ? map[key] : undefined;
  return {
    archetype: entry?.archetype,
    canonicalFeatures: entry?.canonicalFeatures ?? [],
    matchedKey: key,
    levelModel: entry?.levelModel,
  };
}

// A feature applies under `levelModel` unless its appliesWhen.levelModel list excludes it (an empty/
// absent list = always applies). An undeclared level model (undefined) never satisfies a non-empty
// list — undeclared means OFF, never "guess from genre" (v3 monetization layer, §0 fail-closed).
export function appliesUnder(feature, levelModel) {
  const need = feature?.appliesWhen?.levelModel;
  if (!Array.isArray(need) || need.length === 0) return true;
  return levelModel != null && need.includes(levelModel);
}

// Merge a feature's params for a genre. Precedence (low -> high): params.default <
// params.byGenre[longest-prefix over the genre_id] < archetype.featureOverrides[featureId]. Shallow
// merge — each layer overrides matching keys. Returns {} for an unknown feature.
export function resolveParams({ featureId, genreId, kb } = {}) {
  const feature = kb?.features?.[featureId];
  if (!feature) return {};
  const params = feature.params ?? {};
  let merged = { ...(params.default ?? {}) };
  const gKey = longestPrefix(genreId, Object.keys(params.byGenre ?? {}));
  if (gKey) merged = { ...merged, ...params.byGenre[gKey] };
  const { archetype } = resolveGenre({ genreId, kb });
  const over = archetype ? kb?.genres?.[archetype]?.featureOverrides?.[featureId] : undefined;
  if (over) merged = { ...merged, ...over };
  return merged;
}

// The genre-flavored default for a role a feature introduces (casual hard-primary = gems start 20;
// mid-core = crystals start 100). Resolves the archetype from the genre when not passed one.
export function resolveRoleDefault({ role, genreId, kb, archetype } = {}) {
  const arch = archetype ?? resolveGenre({ genreId, kb }).archetype;
  return arch ? kb?.genres?.[arch]?.roleDefaults?.[role] : undefined;
}

// -- validation ---------------------------------------------------------------------------------

// Validate a parsed KB (genres/features/genreMap) against the kb-schema + cross-refs. taxonomy is
// optional: absent -> fail-open with a warning (the taxonomy JSON ships in-tree but need not be
// present). Pure: returns { ok, errors, warnings }.
export function validateKb(kb, schema, taxonomy) {
  const errors = [];
  const warnings = [];
  const one = (data, defName, label) => {
    for (const e of validateNode(data, schema?.definitions?.[defName], schema, "", []))
      errors.push(`${label}: ${e}`);
  };
  for (const [id, g] of Object.entries(kb?.genres ?? {})) one(g, "genreLayer", `genres/${id}`);
  for (const [id, f] of Object.entries(kb?.features ?? {}))
    one(f, "featureLayer", `features/${id}`);
  const map = kb?.genreMap ?? {};
  if (Object.keys(map).length) one(map, "genreMap", "genre-map.json");

  // genre-map key -> real taxonomy path (fail-open when the taxonomy JSON is absent).
  if (!taxonomy)
    warnings.push("taxonomy.json absent — skipping genre-map key cross-check (fail-open).");
  else
    for (const key of Object.keys(map))
      if (!taxonomyHasPath(taxonomy, key))
        errors.push(`genre-map.json: key "${key}" is not a taxonomy path (or "default").`);

  // genre-map integrity: every archetype + canonical feature must resolve to a loaded KB file.
  for (const [key, entry] of Object.entries(map)) {
    if (entry?.archetype && !kb?.genres?.[entry.archetype])
      errors.push(`genre-map.json: key "${key}" -> unknown archetype "${entry.archetype}".`);
    for (const fid of entry?.canonicalFeatures ?? [])
      if (!kb?.features?.[fid])
        errors.push(`genre-map.json: key "${key}" -> unknown feature "${fid}".`);
  }
  return { ok: errors.length === 0, errors, warnings };
}

// -- IO -----------------------------------------------------------------------------------------

const readJsonSafe = (p, fsLike) => {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// Read every *.json in `dir`, keying each by its `key` field (falling back to the filename stem).
// Returns { out, errors } — a duplicate key or a parse failure is an error, never a throw.
const readJsonDir = (dir, fsLike, key) => {
  const out = {};
  const errors = [];
  if (!fsLike.existsSync(dir)) return { out, errors };
  for (const f of fsLike
    .readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()) {
    let data;
    try {
      data = JSON.parse(fsLike.readFileSync(join(dir, f), "utf8"));
    } catch (e) {
      errors.push(
        `${key === "archetypeId" ? "genres" : "features"}/${f}: invalid JSON (${e.message})`,
      );
      continue;
    }
    const id = data?.[key] ?? f.replace(/\.json$/, "");
    if (out[id]) errors.push(`duplicate ${key} "${id}" (${f}).`);
    out[id] = data;
  }
  return { out, errors };
};

// Load + validate the whole KB from disk. Injectable fs/schema/taxonomy paths for tests. Returns
// { ok, absent, kb: { genres, features, genreMap }, errors, warnings }. An absent KB dir is NOT a
// failure (ok:true, absent:true) — the Fable data pass authors it later.
export function loadKb({
  dir = KB_DIR,
  fsLike = nodeFs,
  schemaPath = KB_SCHEMA,
  taxonomyPath = TAXONOMY_PATH,
  root,
} = {}) {
  const empty = { genres: {}, features: {}, genreMap: {} };
  if (!fsLike.existsSync(dir))
    return {
      ok: true,
      absent: true,
      kb: empty,
      errors: [],
      warnings: [`no economy KB at ${dir} — nothing to load (authored by the Fable data pass).`],
    };
  let schema;
  try {
    schema = JSON.parse(fsLike.readFileSync(schemaPath, "utf8"));
  } catch (e) {
    return {
      ok: false,
      absent: false,
      kb: empty,
      errors: [`cannot read kb schema ${schemaPath}: ${e.message}`],
      warnings: [],
    };
  }
  const genres = readJsonDir(join(dir, "genres"), fsLike, "archetypeId");
  const features = readJsonDir(join(dir, "features"), fsLike, "featureId");
  const ioErrors = [...genres.errors, ...features.errors];
  let genreMap = {};
  const mapPath = join(dir, "genre-map.json");
  if (fsLike.existsSync(mapPath)) {
    const parsed = readJsonSafe(mapPath, fsLike);
    if (parsed === null) ioErrors.push("genre-map.json: invalid JSON.");
    else genreMap = parsed;
  }
  const kb = { genres: genres.out, features: features.out, genreMap };
  const taxonomy = loadTaxonomy(taxonomyPath, fsLike, { root });
  const val = validateKb(kb, schema, taxonomy);
  return {
    ok: ioErrors.length === 0 && val.ok,
    absent: false,
    taxonomySource: taxonomySource(taxonomy),
    kb,
    errors: [...ioErrors, ...val.errors],
    warnings: val.warnings,
  };
}

// CLI: node economy-kb.mjs [--dir <kb>] [--schema <p>] [--taxonomy <p>] [--root <project>]
// Refreshes the pd-gdk catalogue cache first when it is over 24 h old (gdk-cache.mjs; offline or no
// key keeps the cache or the shipped genre-ids.json). Prints a JSON verdict (ok/absent/counts/
// taxonomySource/catalogue/errors/warnings), exit 0 ok (or absent) / 1 on errors.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = flag("root") ?? join(HERE, "..", "..");
  const { ensureCatalogue } = await import("./gdk-cache.mjs");
  const cat = await ensureCatalogue({ root });
  const res = loadKb({
    dir: flag("dir") ?? KB_DIR,
    schemaPath: flag("schema") ?? KB_SCHEMA,
    taxonomyPath: flag("taxonomy") ?? TAXONOMY_PATH,
    root,
  });
  const catalogue = cat.reason ? `${cat.state} (${cat.reason})` : cat.state;
  const counts = {
    genres: Object.keys(res.kb.genres).length,
    features: Object.keys(res.kb.features).length,
    genreMapKeys: Object.keys(res.kb.genreMap).length,
  };
  console.log(
    JSON.stringify(
      {
        ok: res.ok,
        absent: res.absent,
        counts,
        taxonomySource: res.taxonomySource,
        catalogue,
        errors: res.errors,
        warnings: res.warnings,
      },
      null,
      2,
    ),
  );
  process.exit(res.ok ? 0 : 1);
}
