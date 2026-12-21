// art-direction-fonts — the decidable half of I293: every font a theme EMITS must be one the art
// direction APPROVED. `art-direction.json` `typography.approved` is the list (family names, e.g.
// "Baloo2", "Nunito"); a theme is a ui-spec / ui-tokens JSON (typography.<role>.font), a Godot
// .tres/.tscn (FontFile ext_resources, SystemFont font_names) or a USS/CSS sheet (-unity-font*
// url(), font-family). Matching is by FAMILY: the font file's base name, lower-cased with
// separators and trailing weight/slant/format suffixes stripped, must EQUAL an approved family —
// so "Baloo2-Bold.ttf" and "Baloo2 SDF.asset" are Baloo2, and "RobotoSlab" is not Roboto. A null/absent font is the engine built-in default, never a breach.
// Absent approved list = unverifiable, never a pass: nothing was approved, so nothing can conform.
import { basename } from "node:path";

const FONT_EXT = /\.(ttf|otf|woff2?|fnt|font|fontdata|asset)$/i;
const GENERIC = new Set(["serif", "sansserif", "monospace", "cursive", "fantasy", "systemui"]);

/** Family key for a font path or name: base name, no extension, lower-case alphanumerics only. */
export function fontKey(font) {
  const base = basename(
    String(font)
      .replaceAll("\\", "/")
      .replace(/^res:\/\//, ""),
  );
  return base
    .replace(FONT_EXT, "")
    .replace(/\s*sdf$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** The approved family list, or null when the art direction does not declare one. */
export function approvedFonts(ad) {
  const list = ad?.typography?.approved;
  return Array.isArray(list) ? list.filter((f) => typeof f === "string" && f.trim()) : null;
}

/** Schema-level rule: a declared `typography.approved` must be a non-empty list of names. */
export function badApprovedList(ad) {
  const t = ad?.typography;
  if (!t || typeof t !== "object" || !("approved" in t)) return [];
  const list = t.approved;
  if (!Array.isArray(list) || !list.length)
    return ["typography.approved: must be a non-empty array of font family names."];
  return list
    .map((f, i) =>
      typeof f === "string" && f.trim() ? null : `typography.approved[${i}]: not a font name.`,
    )
    .filter(Boolean);
}

function jsonFonts(doc) {
  const out = [];
  for (const [role, entry] of Object.entries(doc?.typography ?? {}))
    if (role !== "approved" && typeof entry?.font === "string" && entry.font.trim())
      out.push({ role, font: entry.font });
  return out;
}

function tresFonts(text) {
  const out = [];
  for (const m of String(text).matchAll(/^\[ext_resource\s+([^\]]*)\]/gm)) {
    const type = m[1].match(/\btype="([^"]*)"/)?.[1] ?? "";
    const path = m[1].match(/\bpath="([^"]*)"/)?.[1] ?? "";
    if (/^Font/.test(type) || FONT_EXT.test(path)) out.push({ role: "ext_resource", font: path });
  }
  for (const m of String(text).matchAll(/font_names\s*=\s*PackedStringArray\(([^)]*)\)/g))
    for (const n of m[1].matchAll(/"([^"]+)"/g)) out.push({ role: "SystemFont", font: n[1] });
  return out;
}

function sheetFonts(text) {
  const out = [];
  for (const m of String(text).matchAll(
    /-unity-font(?:-definition)?\s*:\s*url\(\s*["']?([^"')]+)/g,
  ))
    out.push({ role: "-unity-font", font: m[1] });
  for (const m of String(text).matchAll(/font-family\s*:\s*([^;}]+)/g))
    for (const fam of m[1].split(",")) {
      const name = fam.trim().replace(/^["']|["']$/g, "");
      if (name && !GENERIC.has(fontKey(name))) out.push({ role: "font-family", font: name });
    }
  return out;
}

/** Fonts a theme file emits: [{ role, font }]. `path` picks the parser by extension. */
export function themeFonts(path, text) {
  if (/\.json$/i.test(path)) return jsonFonts(JSON.parse(text));
  if (/\.(tres|tscn)$/i.test(path)) return tresFonts(text);
  if (/\.(uss|css)$/i.test(path)) return sheetFonts(text);
  throw new Error(
    `${path}: not a theme this checker reads (.json ui-spec/tokens, .tres/.tscn, .uss/.css)`,
  );
}

// Weight / slant / format suffixes a font FILE carries beyond its family name.
const STYLE_SUFFIX =
  /(thin|hairline|extralight|ultralight|light|regular|normal|book|medium|semibold|demibold|bold|extrabold|ultrabold|black|heavy|italic|oblique|sdf|variablefont|variable|wght|ital|[1-9]00)$/;

/** Family key: fontKey with trailing style/format suffixes stripped ("Roboto-BoldItalic" → roboto). */
export function familyKey(font) {
  let k = fontKey(font);
  for (let m = k.match(STYLE_SUFFIX); m && m[0].length < k.length; m = k.match(STYLE_SUFFIX))
    k = k.slice(0, -m[0].length);
  return k;
}

// EXACT family equality — a prefix match let "Roboto Slab" pass as "Roboto".
const isApproved = (font, approved) => {
  const k = familyKey(font);
  return approved.some((a) => familyKey(a) === k);
};

/**
 * Check themes against the approved list. themes: [{ path, text }].
 * -> { status: pass|fail|unverifiable, approved, fonts[], unapproved[], errors[] }
 */
export function checkThemeFonts(ad, themes) {
  const approved = approvedFonts(ad);
  const fonts = [];
  const errors = [];
  for (const t of themes) {
    try {
      for (const f of themeFonts(t.path, t.text)) fonts.push({ theme: t.path, ...f });
    } catch (e) {
      errors.push(e.message);
    }
  }
  if (!approved?.length)
    return {
      status: "unverifiable",
      approved: approved ?? null,
      fonts,
      unapproved: [],
      errors: [
        ...errors,
        "art direction declares no typography.approved — nothing to check the theme fonts against",
      ],
    };
  const unapproved = fonts.filter((f) => !isApproved(f.font, approved));
  const status = unapproved.length ? "fail" : errors.length ? "unverifiable" : "pass";
  return { status, approved, fonts, unapproved, errors };
}
