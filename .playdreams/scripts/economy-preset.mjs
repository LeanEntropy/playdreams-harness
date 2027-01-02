#!/usr/bin/env node
// economy-preset — genre-benchmark starter packs (extension E5). Each preset under
// .playdreams/economy-presets/ is a COMPLETE valid economy-model for a genre family, its
// benchmark-class numbers sourced from the _economy-design.md benchmark index (stamped
// `genre-guide`) and tuned so the base verdict starts solvent — a healthy baseline Civi tunes
// toward the actual game, never a forecast. `apply` SEEDS economy-model.json and refuses to
// overwrite an existing model without --force (Civi single-writes the artifact); list/show are
// read-only.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { composeModel } from "./economy-compose.mjs";
import { loadKb, resolveGenre } from "./economy-kb.mjs";
import { ECONOMY_MODEL } from "./paths.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const PRESETS_DIR = join(HERE, "..", "economy-presets");

export function listPresets({ fsLike = nodeFs, dir = PRESETS_DIR } = {}) {
  if (!fsLike.existsSync(dir)) return [];
  return fsLike
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const model = JSON.parse(fsLike.readFileSync(join(dir, f), "utf8"));
      return {
        id: f.replace(/\.json$/, ""),
        file: join(dir, f),
        currencies: (model.currencies ?? []).map((c) => c.id),
        segments: (model.segments ?? []).map((s) => s.id),
        thresholds: model.thresholds ?? {},
      };
    });
}

export function loadPreset({ genre, fsLike = nodeFs, dir = PRESETS_DIR } = {}) {
  const src = join(dir, `${genre}.json`);
  return fsLike.existsSync(src) ? JSON.parse(fsLike.readFileSync(src, "utf8")) : null;
}

// A taxonomy-shaped genre id (contains a "/") composes from the KB with that genre's canonical
// features; a bare id keeps the preset-file read path. Returns { model } or { errors }.
function resolveModel({ genre, fsLike, dir, kb, schema }) {
  if (typeof genre === "string" && genre.includes("/")) {
    const loaded = kb ?? loadKb({ fsLike }).kb;
    const { archetype, canonicalFeatures } = resolveGenre({ genreId: genre, kb: loaded });
    if (!archetype) return { errors: [`no archetype for genre "${genre}" — add a genre-map key.`] };
    try {
      return {
        model: composeModel({ genreId: genre, featureIds: canonicalFeatures, kb: loaded, schema })
          .model,
      };
    } catch (e) {
      return { errors: [`compose failed for "${genre}": ${e.message}`] };
    }
  }
  const model = loadPreset({ genre, fsLike, dir });
  if (!model)
    return {
      errors: [
        `unknown preset "${genre}" — available: ${listPresets({ fsLike, dir })
          .map((p) => p.id)
          .join(", ")}`,
      ],
    };
  return { model };
}

export function applyPreset({
  genre,
  root = ".",
  out,
  force = false,
  fsLike = nodeFs,
  dir = PRESETS_DIR,
  kb,
  schema,
} = {}) {
  const { model, errors } = resolveModel({ genre, fsLike, dir, kb, schema });
  if (!model) return { ok: false, errors };
  const dest = out ?? join(root, ECONOMY_MODEL);
  if (fsLike.existsSync(dest) && !force)
    return {
      ok: false,
      errors: [
        `${dest} already exists — Civi single-writes it. Tune the existing model, or re-run with --force to replace it.`,
      ],
    };
  fsLike.mkdirSync(dirname(dest), { recursive: true });
  fsLike.writeFileSync(dest, `${JSON.stringify(model, null, 2)}\n`);
  return {
    ok: true,
    path: dest,
    genre,
    next: "node .playdreams/scripts/economy-review.mjs   # validate + simulate + export the bundle",
  };
}

// CLI: node .playdreams/scripts/economy-preset.mjs list [--json]
//        | show --genre <id> | apply --genre <id> [--root <dir>] [--out <path>] [--force]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const [verb, ...rest] = process.argv.slice(2);
  const flag = (n) => {
    const i = rest.indexOf(`--${n}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const genre = flag("genre");
  if (verb === "list") {
    const rows = listPresets();
    if (rest.includes("--json")) console.log(JSON.stringify(rows, null, 2));
    else
      for (const p of rows)
        console.log(
          `${p.id}  currencies: ${p.currencies.join("+")}  segments: ${p.segments.length}`,
        );
    process.exit(0);
  } else if (verb === "show" && genre) {
    const m = loadPreset({ genre });
    if (!m) {
      console.error(`unknown preset "${genre}"`);
      process.exit(1);
    }
    console.log(JSON.stringify(m, null, 2));
    process.exit(0);
  } else if (verb === "apply" && genre) {
    const r = applyPreset({
      genre,
      root: flag("root") ?? ".",
      out: flag("out"),
      force: rest.includes("--force"),
    });
    for (const e of r.errors ?? []) console.error(e);
    if (r.ok) {
      console.log(`seeded ${r.path} from the ${r.genre} preset`);
      console.log(r.next);
    }
    process.exit(r.ok ? 0 : 1);
  } else {
    console.error(
      "usage: economy-preset.mjs list [--json] | show --genre <id> | apply --genre <id> [--root <dir>] [--out <path>] [--force]",
    );
    process.exit(2);
  }
}
