// Pure composition of ONE jen-generate-cli.mjs invocation. Everything this module knows is
// a rule the CLI already enforces; stating it here means a bad combination fails before a
// process is spawned rather than after a warning on stderr.
import { createHash } from "node:crypto";
import { REF_CAPABLE_BACKENDS } from "./jen-generate-cli.mjs";
import { ASSET_TYPES, REF_ROLES } from "./prompt-recipes.mjs";
import {
  DEFAULT_BACKEND,
  DEFAULT_MODEL,
  modelEntry,
  QUALITIES,
  SIZES,
} from "./sprite-studio-backends.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { OUTPUT_FORMATS } from "./transparency.mjs";

// Re-exported so the brief's `ASSET_TYPES` interface still holds; prompt-recipes.mjs is the one
// place that declares the vocabulary — importing it here (not restating it) is what keeps this
// module from refusing an asset type the real CLI accepts.
export { ASSET_TYPES };

const bad = (m) => {
  throw new StoreError("BAD_FIELD", m);
};

export function composePrompt({ prompt, descriptor, styleNotes }) {
  return [prompt, descriptor, styleNotes]
    .map((s) => String(s ?? "").trim())
    .filter(Boolean)
    .join(". ");
}

export const promptSha256 = (text) => createHash("sha256").update(text).digest("hex");

export function buildImageArgv(plan) {
  const {
    outPath,
    backend = DEFAULT_BACKEND,
    model = DEFAULT_MODEL,
    size,
    quality,
    assetType,
    background = "transparent",
    outputFormat,
    artDirectionPath,
    label,
    refs = [],
    seed = null,
    dryRun = false,
  } = plan;
  if (!String(plan.prompt ?? "").trim()) bad("a prompt is required");
  const prompt = composePrompt(plan);
  if (!outPath) bad("an output path is required");
  const sizes = modelEntry(backend, model)?.sizes ?? SIZES;
  if (!sizes.includes(size)) bad(`size must be one of ${sizes.join(" | ")} for ${model}`);
  if (!QUALITIES.includes(quality)) bad(`quality must be one of ${QUALITIES.join(" | ")}`);
  if (!ASSET_TYPES.includes(assetType)) bad(`asset type must be one of ${ASSET_TYPES.join(" | ")}`);
  if (!["transparent", "opaque"].includes(background))
    bad('background must be "transparent" or "opaque"');
  // Two different questions, per transparency.mjs: is the format a real output_format at all,
  // then (narrower) may THIS format carry the alpha a transparent background needs.
  if (outputFormat && !OUTPUT_FORMATS.includes(outputFormat))
    bad(`output format must be one of ${OUTPUT_FORMATS.join(" | ")}`);
  // Only PNG may carry the alpha the harness then verifies.
  if (background === "transparent" && outputFormat && outputFormat !== "png")
    bad("a transparent background may pair with only png output");
  const format = background === "transparent" ? "png" : (outputFormat ?? "png");
  // Refs are per MODEL: openai/google take them on every model, RunComfy only on its edit models
  // (which also require one). The cap is the catalogue's maxRefs, read from the transport.
  const entry = modelEntry(backend, model);
  const takesRefs = entry ? entry.refCapable : REF_CAPABLE_BACKENDS.includes(backend);
  if (refs.length && !takesRefs)
    bad(
      `--ref images reach only the ${REF_CAPABLE_BACKENDS.join(" and ")} backends and RunComfy edit models; ${backend} ${model} would drop them`,
    );
  if (entry?.maxRefs && refs.length > entry.maxRefs)
    bad(`${model} accepts at most ${entry.maxRefs} reference images (got ${refs.length})`);
  if (entry?.refsRequired && !refs.length)
    bad(`${model} is an edit model and needs at least one reference image`);

  const argv = [
    "--prompt",
    prompt,
    "--out",
    outPath,
    "--backend",
    backend,
    "--model",
    model,
    "--size",
    size,
    "--quality",
    quality,
    "--asset-type",
    assetType,
    "--background",
    background,
    "--output-format",
    format,
  ];
  if (artDirectionPath) argv.push("--art-direction", artDirectionPath);
  if (label) argv.push("--label", label);
  for (const r of refs) {
    if (!REF_ROLES.includes(r.role)) bad(`ref role must be one of ${REF_ROLES.join(" | ")}`);
    argv.push("--ref", `${r.role}:${r.path}`);
  }
  if (seed != null) argv.push("--seed", String(seed));
  if (dryRun) argv.push("--dry-run");
  return [...argv, ...passthroughArgv(plan.passthrough)];
}

/** The jen-generate-cli flags an art-gen job passes through unchanged (the CLI re-checks each). */
export function passthroughArgv(pt) {
  if (!pt) return [];
  const argv = [];
  if (pt.character) argv.push("--character", pt.character);
  if (pt.allowPaintedText) argv.push("--allow-painted-text");
  if (pt.noTaste) argv.push("--no-taste");
  if (pt.perception) argv.push("--perception", pt.perception);
  if (pt.probeLive) argv.push("--probe-live");
  else if (pt.probe) argv.push("--probe");
  if (Number.isFinite(pt.allowUnpricedSpend))
    argv.push("--allow-unpriced-spend", String(pt.allowUnpricedSpend));
  return argv;
}
