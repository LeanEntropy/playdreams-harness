// art-gen's argument surface: every jen-generate-cli flag under the same name (parity, pinned by
// art-gen-args.test.mjs against the CLI's own parser), plus art-gen's own. FLAGS is the ONE table:
// the parser reads it, and _art-studio.md's flag reference is checked against it by a test.
import { PERCEIVE_FLAGS, PERCEIVE_SUBCOMMANDS } from "./art-gen-args-perceive.mjs";
import { parseLayerFlag } from "./art-gen-layers.mjs";
import { REF_ROLES } from "./prompt-recipes.mjs";
import { OUTPUT_FORMATS, QUALITY_TIERS } from "./transparency.mjs";

const enumOf = (name, allowed) => (v) => {
  if (!allowed.includes(v))
    throw new Error(`--${name} must be one of ${allowed.join("|")}; got "${v ?? ""}"`);
  return v;
};
const intOf = (name) => (v) => {
  if (!/^\d+$/.test(String(v))) throw new Error(`--${name} must be a whole number; got "${v}"`);
  return Number(v);
};
const usdOf = (name) => (v) => {
  const n = Number(v);
  if (v == null || v === "" || !Number.isFinite(n) || n < 0)
    throw new Error(`--${name} must be a dollar amount; got "${v ?? ""}"`);
  return n;
};
function refOf(v) {
  const s = String(v ?? "");
  const i = s.indexOf(":");
  const role = i > 0 ? s.slice(0, i) : "";
  const path = i > 0 ? s.slice(i + 1) : "";
  if (!REF_ROLES.includes(role) || !path)
    throw new Error(`--ref must be <role>:<path> with role in ${REF_ROLES.join("|")}; got "${s}"`);
  return { role, path };
}
const text = (v) => String(v);

/**
 * flag -> { key, parse? (a value flag) | set (a switch's value), list?, scope, help }.
 * scope: "cli" = jen-generate-cli's own flag; "art-gen" = art-gen only; "approval" = consent.
 */
export const FLAGS = Object.freeze({
  prompt: { key: "prompt", parse: text, scope: "cli", help: "what to draw" },
  out: {
    key: "out",
    parse: text,
    scope: "cli",
    help: "also write the result to this repo-relative .png",
  },
  batch: {
    key: "batchPath",
    parse: text,
    scope: "cli",
    help: "JSON roster [{prompt, out, label, size, model, character, refs, ...}]: one job, one quote",
  },
  backend: {
    key: "backend",
    parse: text,
    scope: "cli",
    help: "openai | google | runcomfy (default: from --model, else JEN_DEFAULT_ART_TOOL)",
  },
  model: {
    key: "model",
    parse: text,
    scope: "cli",
    help: "any catalogue model, e.g. gpt-image-2.5-flare",
  },
  size: { key: "size", parse: text, scope: "cli", help: "1024x1024 | 1024x1536 | 1536x1024" },
  quality: {
    key: "quality",
    parse: enumOf("quality", QUALITY_TIERS),
    scope: "cli",
    help: "the model's quality tier",
  },
  character: {
    key: "character",
    parse: text,
    scope: "cli",
    help: "identity-sheet name: regenerate from its approved baseline (refused without one)",
  },
  "allow-painted-text": {
    key: "allowPaintedText",
    set: true,
    scope: "cli",
    help: "deliberate unreadable in-world text only",
  },
  label: {
    key: "label",
    parse: text,
    scope: "cli",
    help: "a short name (also the identity-sheet route key)",
  },
  "asset-type": {
    key: "assetType",
    parse: text,
    scope: "cli",
    help: "a prompt-recipe asset type (sprite, item, background, ...)",
  },
  seed: {
    key: "seed",
    parse: intOf("seed"),
    scope: "cli",
    help: "provider seed, where the model takes one",
  },
  ref: {
    key: "refs",
    parse: refOf,
    list: true,
    scope: "cli",
    help: "<role>:<path> reference image, repeatable",
  },
  "art-direction": {
    key: "artDirection",
    parse: text,
    scope: "cli",
    help: "art-direction.json to style against (default: the project's)",
  },
  background: {
    key: "background",
    parse: enumOf("background", ["transparent", "opaque"]),
    scope: "cli",
    help: "transparent | opaque (default: the asset type decides)",
  },
  "output-format": {
    key: "outputFormat",
    parse: enumOf("output-format", OUTPUT_FORMATS),
    scope: "cli",
    help: "png only: the studio store keeps canonical PNG",
  },
  transparency: {
    key: "background",
    set: "transparent",
    scope: "cli",
    help: "alias of --background transparent",
  },
  "dry-run": {
    key: "dryRun",
    set: true,
    scope: "cli",
    help: "quote and validate the job; record and spend nothing",
  },
  "no-taste": {
    key: "noTaste",
    set: true,
    scope: "cli",
    help: "ignore Jen's taste memory for this run",
  },
  "approve-cost": {
    key: "approveCost",
    set: true,
    scope: "cli",
    help: "accepted for compatibility; approves nothing",
  },
  probe: { key: "probe", set: true, scope: "cli", help: "check the backend answers first" },
  "probe-live": {
    key: "probeLive",
    set: true,
    scope: "cli",
    help: "--probe plus one small real image (spends)",
  },
  "allow-unpriced-spend": {
    key: "allowUnpricedSpend",
    parse: usdOf("allow-unpriced-spend"),
    scope: "cli",
    help: "spend on an unpriced model at this declared per-image USD",
  },
  subject: {
    key: "subject",
    parse: text,
    scope: "art-gen",
    help: "slug the images are filed under on the Images page",
  },
  "character-id": {
    key: "characterId",
    parse: text,
    scope: "art-gen",
    help: "bind the images to a stored studio character",
  },
  count: {
    key: "count",
    parse: intOf("count"),
    scope: "art-gen",
    help: "images of the one prompt (1-8)",
  },
  "from-image": {
    key: "fromImageId",
    parse: text,
    scope: "art-gen",
    help: "i-NNN stored image to edit from (lineage parent)",
  },
  layer: {
    key: "layers",
    parse: parseLayerFlag,
    list: true,
    scope: "art-gen",
    help: "<name>:<element>: a layered scene; repeatable",
  },
  layers: {
    key: "layersPath",
    parse: text,
    scope: "art-gen",
    help: "JSON [{name, prompt, z?}] for a layered scene",
  },
  "approval-request": {
    key: "approvalRequest",
    parse: text,
    scope: "approval",
    help: "retry after the artist approved the studio card",
  },
  "approve-usd": {
    key: "approveUsd",
    parse: usdOf("approve-usd"),
    scope: "approval",
    help: "HUMAN TERMINAL ONLY: approve up to this amount",
  },
  ...PERCEIVE_FLAGS,
});

const wanHost = enumOf("video-provider", ["runcomfy", "dashscope"]);
/** Flags `quote` also takes for a video take quote. */
export const TAKE_QUOTE_FLAGS = Object.freeze({
  kind: {
    key: "kind",
    parse: enumOf("kind", ["image", "take"]),
    scope: "art-gen",
    help: "image | take",
  },
  "duration-sec": {
    key: "durationSec",
    parse: intOf("duration-sec"),
    scope: "art-gen",
    help: "take length",
  },
  "aspect-ratio": { key: "aspectRatio", parse: text, scope: "art-gen", help: "take aspect" },
  "video-provider": { key: "provider", parse: wanHost, scope: "art-gen", help: "Wan 2.2 host" },
});

export const SUBCOMMANDS = Object.freeze({
  generate: "record, then generate one image, a --batch or a layered scene",
  quote: "price a job (same flags as generate); spends nothing",
  images: "past runs as the Images page lists them",
  image: "one stored image's full record and its lineage (--id i-NNN)",
  list: "the art registry gallery (every recorded art file, generated or not)",
  ...PERCEIVE_SUBCOMMANDS,
});
/** The read subcommands' filters: name -> integer? (each is `--<name> <value>`). */
export const READ_FLAGS = Object.freeze({
  images: {
    subject: false,
    tag: false,
    op: false,
    approved: false,
    model: false,
    text: false,
    offset: true,
    limit: true,
  },
  image: { id: false },
  list: {
    location: false,
    kind: false,
    origin: false,
    actor: false,
    model: false,
    text: false,
    offset: true,
    limit: true,
  },
});

/** argv after the subcommand -> { opts } | throws on an unknown flag or a bad value. */
export function parseFlags(argv, table) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith("--") || tok.length < 3) throw new Error(`bad argument: ${tok}`);
    const eq = tok.indexOf("=");
    const name = eq > 0 ? tok.slice(2, eq) : tok.slice(2);
    const spec = table[name];
    if (!spec) throw new Error(`unknown flag --${name}`);
    if (spec.set !== undefined) {
      out[spec.key] = spec.set;
      continue;
    }
    const value = eq > 0 ? tok.slice(eq + 1) : argv[++i];
    if (value === undefined) throw new Error(`--${name} needs a value`);
    const v = spec.parse(value);
    if (spec.list) out[spec.key] = [...(out[spec.key] ?? []), v];
    else out[spec.key] = v;
  }
  return out;
}

export const readTable = (cmd) =>
  Object.fromEntries(
    Object.entries(READ_FLAGS[cmd]).map(([f, isInt]) => [
      f,
      { key: f, parse: isInt ? intOf(f) : text },
    ]),
  );
