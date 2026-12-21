// The perception surface: the limits and defaults every entry point shares, art_generate_image's
// `perceive` schema, art_extract's flat fields, and art-gen's perception flags (folded into the same
// `perceive` array, so the CLI, MCP and chat build one plan digest). No heavy imports: art-gen-args
// and the action schemas load it.
export const PERCEIVE_MODES = Object.freeze(["mask", "normals", "depth"]);
export const DEFAULTS = Object.freeze({
  mask: { tier: "1K", thinking: "medium" },
  normals: { tier: "2K", thinking: "high" },
  depth: { tier: "2K", thinking: "high" },
});
export const LIMITS = Object.freeze({
  sourceBytes: 64 * 1024 * 1024,
  side: 4096,
  pixels: 16_777_216,
  items: 4,
  targets: 8,
  text: 200,
  outputBytes: 512 * 1024 * 1024,
});
export const LABEL_RE = /^[a-z][a-z0-9-]{0,39}$/;

const int = { type: "integer", minimum: 0, maximum: 4096 };
const label = { type: "string", pattern: LABEL_RE.source };
const ONE = {
  type: "object",
  properties: {
    mode: { type: "string", enum: [...PERCEIVE_MODES] },
    source: { type: "string", maxLength: 400, description: "repo-relative PNG (or fromImageId)" },
    target: { type: "string", maxLength: LIMITS.text, description: "mask: what to cut out" },
    boxes: {
      type: "array",
      maxItems: LIMITS.targets,
      items: {
        type: "object",
        properties: { label, x: int, y: int, w: int, h: int },
        required: ["x", "y", "w", "h"],
        additionalProperties: false,
      },
    },
    points: {
      type: "array",
      maxItems: LIMITS.targets,
      items: {
        type: "object",
        properties: { label, x: int, y: int },
        required: ["x", "y"],
        additionalProperties: false,
      },
    },
    tier: { type: "string", enum: ["1K", "2K"] },
    thinking: { type: "string", enum: ["medium", "high"] },
    steer: { type: "string", maxLength: 40, description: "a steering suffix name" },
  },
  required: ["mode"],
  additionalProperties: false,
};
/** art_generate_image's `perceive` field: one to four extractions from one source. */
export const PERCEIVE_SHAPE = {
  type: "array",
  minItems: 1,
  maxItems: LIMITS.items,
  items: ONE,
  description: "extract a mask, normals or depth from one source image (Nano Banana 3)",
};

/** art_extract's fields: one extraction, flat (the same item as one `perceive` entry). */
export const EXTRACT_FIELDS = ONE.properties;

const csvInts = (flag, n, v) => {
  const s = String(v ?? "");
  const eq = s.indexOf("=");
  const nums = (eq > 0 ? s.slice(eq + 1) : s).split(",");
  if (nums.length !== n || !nums.every((x) => /^\d+$/.test(x.trim())))
    throw new Error(
      `--${flag} must be [label=]${n === 4 ? "x,y,w,h" : "x,y"} in source pixels; got "${s}"`,
    );
  const [x, y, w, h] = nums.map(Number);
  return { ...(eq > 0 ? { label: s.slice(0, eq) } : {}), x, y, ...(n === 4 ? { w, h } : {}) };
};
const oneOf = (flag, allowed) => (v) => {
  if (!allowed.includes(v))
    throw new Error(`--${flag} must be one of ${allowed.join("|")}; got "${v}"`);
  return v;
};
const text = (v) => String(v);

/** art-gen's perception flags (spread into FLAGS; the _art-studio.md reference lists each). */
export const PERCEIVE_FLAGS = Object.freeze({
  perceive: {
    key: "perceiveMode",
    parse: oneOf("perceive", PERCEIVE_MODES),
    scope: "art-gen",
    help: "extract mask | normals | depth from one source (Nano Banana 3)",
  },
  source: {
    key: "perceiveSource",
    parse: text,
    scope: "art-gen",
    help: "repo-relative source PNG",
  },
  target: { key: "perceiveTarget", parse: text, scope: "art-gen", help: "mask: what to cut out" },
  box: {
    key: "perceiveBoxes",
    parse: (v) => csvInts("box", 4, v),
    list: true,
    scope: "art-gen",
    help: "mask: [label=]x,y,w,h in source pixels; repeatable",
  },
  point: {
    key: "perceivePoints",
    parse: (v) => csvInts("point", 2, v),
    list: true,
    scope: "art-gen",
    help: "mask: [label=]x,y in source pixels; repeatable",
  },
  tier: {
    key: "perceiveTier",
    parse: oneOf("tier", ["1K", "2K"]),
    scope: "art-gen",
    help: "map size",
  },
  thinking: {
    key: "perceiveThinking",
    parse: oneOf("thinking", ["medium", "high"]),
    scope: "art-gen",
    help: "model thinking level",
  },
  steer: {
    key: "perceiveSteer",
    parse: text,
    scope: "art-gen",
    help: "normals/depth steering suffix",
  },
  // Parity with jen-generate-cli's flag set: the CLI's --perception is the request file art-gen
  // itself writes for a --perceive job, so art-gen refuses it with the flag to use instead.
  perception: {
    key: "perceptionPath",
    parse: () => {
      throw new Error("--perception is jen-generate-cli's internal request file; use --perceive");
    },
    scope: "cli",
    help: "jen-generate-cli's internal request file (refused here; use --perceive)",
  },
});

export const PERCEIVE_SUBCOMMANDS = Object.freeze({
  "perceive-decode": "re-run or resume decoding a stored perception map (--map i-NNN); free",
});

const FOLD = {
  perceiveSource: "source",
  perceiveTarget: "target",
  perceiveBoxes: "boxes",
  perceivePoints: "points",
  perceiveTier: "tier",
  perceiveThinking: "thinking",
  perceiveSteer: "steer",
};

/** Parsed flags with the perception ones folded into `perceive: [{ mode, ... }]`. */
export function foldPerceive(args) {
  const { perceiveMode, ...rest } = args;
  const item = {};
  for (const [k, field] of Object.entries(FOLD))
    if (rest[k] !== undefined) {
      item[field] = rest[k];
      delete rest[k];
    }
  if (perceiveMode === undefined) {
    if (Object.keys(item).length)
      throw new Error("--source/--target/--box/--point/--tier/--thinking/--steer need --perceive");
    return args;
  }
  return { ...rest, perceive: [{ mode: perceiveMode, ...item }] };
}
