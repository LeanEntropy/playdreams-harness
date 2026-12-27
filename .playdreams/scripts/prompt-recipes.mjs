// Per-tool (prompt-family) art-prompt recipes + the family resolver. Single source of truth shared by
// jen-generate.mjs's shapePrompt (the auto-scaffold) and the _prompting-gpt-image-2.md craft doc (its
// recipe block is kept in sync by a drift-guard test). Pure: no I/O.
// (Design rationale is recorded in the harness R&D log — dev-only, not shipped.)
// FLAT_KEY_COLOR is imported, never re-declared: it is a TWO-SIDED contract with jen-remove-bg and
// jen-config owns it. The import is type-only in spirit — jen-config does no I/O at module load.
import { refPreambleFor } from "./image-model-profiles.mjs";
import { FLAT_KEY_COLOR } from "./jen-config.mjs";

// A backend is a transport; the prompt *dialect* is set by the model. Normalize to a family so recipes
// and shaping key on dialect, not transport. gpt-image-2 + FLUX are natural-language; SDXL is tag-based
// (reserved for the deferred ComfyUI work).
export function promptFamily({ backend, model } = {}) {
  if (backend === "openai") return "gpt-image-2";
  if (backend === "runcomfy" && String(model).startsWith("openai/")) return "gpt-image-2";
  if (backend === "runcomfy") return "flux"; // RunComfy's default model is FLUX-2-dev
  if (backend === "google") return "nano-banana";
  if (backend === "comfyui-local") return "sdxl"; // reserved; refine from model/workflow later
  return "generic";
}

// Canonical asset-type vocabulary that --asset-type validates against. A typo errors; a valid type with
// no recipe for the active family is a documented no-op (gpt-image-2 and flux have recipes; sdxl/generic are no-ops).
export const ASSET_TYPES = [
  "sprite",
  "character",
  "portrait",
  "icon",
  "item",
  "ui_panel",
  "background",
  "tileset",
  "vfx",
  "splash",
];

// Structural framing shared by the natural-language families (gpt-image-2, flux). The framing is
// model-agnostic, so both families reference the SAME object (DRY — no drift between copies).
const NL_RECIPES = {
  sprite: {
    framing: "single subject, centered, full body in frame",
    background: "plain flat background",
    lighting: "even flat lighting",
    constraints: "no text, no UI, no ground shadow",
  },
  character: {
    framing: "single character, centered, full body, neutral idle pose",
    background: "plain flat background",
    constraints: "no text",
  },
  portrait: {
    framing: "head-and-shoulders portrait, centered, facing camera",
    background: "simple backdrop",
    constraints: "no text",
  },
  icon: {
    framing: "single flat icon, centered, bold simple silhouette",
    background: "solid background",
    constraints: "no text, minimal detail",
  },
  item: {
    framing: "single game item, centered, three-quarter view",
    background: "plain background",
    lighting: "soft studio lighting",
    constraints: "no text",
  },
  ui_panel: { framing: "game UI panel mockup, clean layout, crisp edges" },
  background: {
    framing: "wide environment scene, no focal character, depth and atmosphere",
    constraints: "no text, no UI",
  },
  tileset: {
    framing: "seamless tileable texture, top-down, no perspective",
    lighting: "uniform lighting",
    constraints: "no text, edges align for tiling",
  },
  // An OPAQUE vfx (--background opaque) is painted white on pure black, then cut with
  // jen-remove-bg.mjs --alpha-from-luma: soft glow edges survive, which a colour key destroys. A
  // transparent request rewrites this clause to its own key or alpha phrase (recipeFor).
  vfx: {
    framing: "single visual effect element, centered",
    background: "pure black background, effect drawn in white and light colours",
    constraints: "no text",
  },
  splash: { framing: "key art cover composition, strong focal subject" },
};

// Typed clauses per family/asset-type. STRUCTURAL only (framing/background/lighting/constraints) —
// never palette or style (injected separately, owned by the base pass) and never readability (the base
// pass owns "readable at 64px"). Kept terse so the assembled prompt stays content-first; long prompts
// can override style (design master rule, §2.5).
export const RECIPES = {
  "gpt-image-2": NL_RECIPES,
  flux: NL_RECIPES,
  "nano-banana": NL_RECIPES,
  // sdxl: {}   reserved (tag-based; load-bearing quality boosters + negatives — banked in harness R&D)
};

const CLAUSE_ORDER = ["framing", "background", "lighting", "constraints"];

// Throw on an unknown asset-type (fail fast on typos). No-op when assetType is falsy.
export function validateAssetType(assetType) {
  if (!assetType) return;
  if (!ASSET_TYPES.includes(assetType))
    throw new Error(`unknown --asset-type "${assetType}"; valid: ${ASSET_TYPES.join(", ")}`);
}

// The recipe for a family+asset-type, or null when the family has no recipe for it (e.g. sdxl,
// generic) or no assetType was given. Assumes assetType already validated.
//
// `alphaStrategy` (resolved by transparency.mjs's alphaStrategyFor — the single resolver, NEVER
// re-derived here) rewrites the BACKGROUND clause, because a background clause is exactly what
// defeats a transparent request. Two opposite corrections:
//   - "native": the model returns real alpha, and per OpenAI the prompt OUTRANKS
//     background:"transparent" — a clause like "plain flat background" makes the model paint one and
//     the caller gets an opaque sprite with nothing to key it afterwards. Drop the clause entirely.
//   - "flat-key": the backend paints ONE exact color that is keyed back out to alpha afterwards, so
//     name that color in the prompt. "plain flat background" and the keyer's color could always
//     disagree silently; this makes the prompt say what jen-remove-bg will actually strip.
// This deliberately does NOT branch on `family`. Native alpha is a property of the MODEL and a
// family is backend-shaped, so `family === "gpt-image-2"` claimed native alpha for ANY openai model
// — dropping the clause AND naming no key colour, on a request that then got neither.
//
// `transparencyPhrase` (the model's profile, image-model-profiles.mjs) is the native-alpha phrasing
// the provider's own guide asks for — gpt-image-2.6 wants an isolated subject named in the prompt as
// well as background:"transparent". Absent, the native path keeps dropping the clause.
export function recipeFor(
  family,
  assetType,
  { alphaStrategy = "none", flatKeyColor, transparencyPhrase } = {},
) {
  if (!assetType) return null;
  const recipe = RECIPES[family]?.[assetType] ?? null;
  if (!recipe || alphaStrategy === "none") return recipe;
  if (alphaStrategy === "native") {
    const { background: _dropped, ...rest } = recipe;
    return transparencyPhrase ? { ...rest, background: transparencyPhrase } : rest;
  }
  if (!recipe.background) return recipe;
  return { ...recipe, background: `solid ${flatKeyColor ?? FLAT_KEY_COLOR} background` };
}

// Ordered, non-empty structural clauses as one comma-joined string ("" when no recipe).
export function recipeClauseString(recipe) {
  if (!recipe) return "";
  return CLAUSE_ORDER.map((k) => recipe[k])
    .filter(Boolean)
    .join(", ");
}

// A short, bounded style descriptor from art-direction (artStyle + visualVibe), capped to 12 words so
// it stays a trailing modifier and can't override the subject. "" when neither field is present.
export function styleDescriptor(artDirection = {}) {
  const parts = [artDirection.artStyle, artDirection.visualVibe]
    .filter(Boolean)
    .map((s) => String(s).trim())
    .filter(Boolean);
  if (!parts.length) return "";
  const s = parts.join(", ").split(/\s+/).slice(0, 12).join(" ");
  return `style: ${s}`;
}

// Reference-image roles (validated by the CLI) + the role-preamble the google/Nano-Banana path prepends.
export const REF_ROLES = ["pose", "style", "background", "character", "object"];

// Per model (image-model-profiles.mjs): OpenAI's guide numbers each input and states its role; a
// model with no profile keeps the role-list preamble the google path always sent.
export function refPreamble(refs, model) {
  return refPreambleFor(refs, model);
}
