// popup-skin-fields — what a PopupSkin is made of, read from the CONTRACT (and the skin spec), never
// from a list baked into the emitter: texture slots = contract.slots (in contract order), palette keys
// + defaults = contract.skinFields.palette, font roles -> resource property = contract.skinFields.fonts.
// Also resolves each skin's own token file (spec.tokens, default docs/ui/tokens.json).
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export const DEFAULT_TOKENS = "docs/ui/tokens.json";

// Only for a contract that predates `skinFields` (a project that has not re-installed the kit).
const LEGACY_PALETTE = {
  scrim_color: [0, 0, 0, 0.55],
  title_color: "#3a2415",
  title_outline_color: [0, 0, 0, 0],
  body_text_color: "#3a2415",
  subtext_color: [0.4, 0.34, 0.28, 1],
  button_text_color: "#ffffff",
  button_text_outline_color: [0, 0, 0, 0],
  icon_tint: "#ffffff",
  glyph_tint: "#ffffff",
  owned_color: [0.247, 0.663, 0.306, 1],
};
const LEGACY_FONTS = { display: "display_font", body: "body_font" };

// contract -> { slotIds, palette: {key: default}, fonts: {role: property} }
export function skinFields(contract) {
  const sf = contract?.skinFields || {};
  return {
    slotIds: contract?.slots ? Object.keys(contract.slots) : [],
    palette: sf.palette || LEGACY_PALETTE,
    fonts: sf.fonts || LEGACY_FONTS,
  };
}

// Every slot named by the spec (procedural metrics or textures) must be a contract slot.
export function assertKnownSlots(spec, slotIds) {
  const named = [...Object.keys(spec.slots || {}), ...Object.keys(spec.textures || {})];
  for (const s of named)
    if (!slotIds.includes(s))
      throw new Error(`unknown slot "${s}" — contract slots: ${slotIds.join(", ")}`);
}

export function assertKnownFonts(spec, fonts) {
  const roles = Object.keys(fonts);
  for (const r of Object.keys(spec.fonts || {}))
    if (!roles.includes(r))
      throw new Error(`unknown font role "${r}" — contract font roles: ${roles.join(", ")}`);
}

// The skin's token file. An explicit `tokens` that is missing is an error; the default is optional.
export function loadSkinTokens(root, spec) {
  const rel = spec.tokens || DEFAULT_TOKENS;
  const p = isAbsolute(rel) ? rel : join(root, rel);
  if (!existsSync(p)) {
    if (spec.tokens) throw new Error(`skin "${spec.id}": token file not found: ${p}`);
    return null;
  }
  return JSON.parse(readFileSync(p, "utf8"));
}
