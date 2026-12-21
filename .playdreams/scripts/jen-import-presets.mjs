/**
 * jen-import-presets.mjs
 *
 * Godot 4.6+ asset-import preset writer.
 * Ported from the maintainer's earlier Python import-preset tool (2026-04-10).
 *
 * Public API:
 *   classifyAsset(path)   -> preset name string
 *   presetFor(kind)       -> { importer, type, params }
 *   renderImport(path, kind) -> .import INI text
 *   writeImport(assetPath)   -> writes <assetPath>.import sidecar (side-effect)
 *
 * CLI: node jen-import-presets.mjs <assetPath>
 */

import "./lib/script-run.mjs";
import { writeFileSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import { pathToFileURL } from "node:url";

// ---------------------------------------------------------------------------
// Texture preset infrastructure
// ---------------------------------------------------------------------------

/** @type {Record<string, unknown>} */
const TEXTURE_BASE = {
  "compress/mode": 0,
  "compress/high_quality": false,
  "compress/lossy_quality": 0.7,
  "compress/hdr_compression": 1,
  "compress/normal_map": 0,
  "compress/channel_pack": 0,
  "mipmaps/generate": false,
  "mipmaps/limit": -1,
  "roughness/mode": 0,
  "roughness/src_normal": "",
  "process/fix_alpha_border": true,
  "process/premult_alpha": false,
  "process/normal_map_invert_y": false,
  "process/hdr_as_srgb": false,
  "process/hdr_clamp_exposure": false,
  "process/size_limit": 2048,
  "detect_3d/compress_to": 0,
  "svg/scale": 1.0,
  "editor/scale_with_editor_scale": false,
  "editor/convert_colors_with_editor_theme": false,
};

/**
 * @param {Record<string, unknown>} override
 * @returns {{ importer: string, type: string, params: Record<string, unknown> }}
 */
function texture(override) {
  return {
    importer: "texture",
    type: "CompressedTexture2D",
    params: { ...TEXTURE_BASE, ...override },
  };
}

// ---------------------------------------------------------------------------
// Font preset infrastructure
// ---------------------------------------------------------------------------

/** @type {Record<string, unknown>} */
const FONT_BASE = {
  "Rendering/antialiasing": 1,
  "Rendering/generate_mipmaps": false,
  "Rendering/disable_embedded_bitmaps": true,
  "Rendering/multichannel_signed_distance_field": false,
  "Rendering/msdf_pixel_range": 8,
  "Rendering/msdf_size": 48,
  "Rendering/allow_system_fallback": true,
  "Rendering/force_autohinter": false,
  "Rendering/modulate_color_glyphs": false,
  "Rendering/hinting": 1,
  "Rendering/subpixel_positioning": 1,
  "Rendering/keep_rounding_remainders": true,
  "Rendering/oversampling": 0.0,
  "metadata/compress": true,
};

/**
 * @param {Record<string, unknown>} override
 * @returns {{ importer: string, type: string, params: Record<string, unknown> }}
 */
function font(override) {
  return {
    importer: "font_data_dynamic",
    type: "FontFile",
    params: { ...FONT_BASE, ...override },
  };
}

// ---------------------------------------------------------------------------
// Preset table (mirrors PRESETS dict from presets.py)
// ---------------------------------------------------------------------------

/** @type {Record<string, { importer: string, type: string, params: Record<string, unknown>, forward_compat?: boolean }>} */
const PRESETS = {
  // --- 2D sprites ---
  "2d_sprite_smooth": texture({
    "compress/mode": 0,
    "mipmaps/generate": false,
    "process/fix_alpha_border": true,
    "detect_3d/compress_to": 0,
  }),

  "2d_sprite_pixel": texture({
    "compress/mode": 0,
    "mipmaps/generate": false,
    "process/fix_alpha_border": true,
    "process/size_limit": 0,
    "detect_3d/compress_to": 0,
  }),

  ui_sprite: texture({
    "compress/mode": 0,
    "mipmaps/generate": false,
    "process/fix_alpha_border": true,
    "detect_3d/compress_to": 0,
  }),

  ui_background: texture({
    "compress/mode": 0,
    "mipmaps/generate": false,
    "process/fix_alpha_border": false,
    "process/size_limit": 2048,
    "detect_3d/compress_to": 0,
  }),

  portrait: texture({
    "compress/mode": 0,
    "mipmaps/generate": false,
    "process/fix_alpha_border": true,
    "process/size_limit": 2048,
    "detect_3d/compress_to": 0,
  }),

  // --- PBR tileable ---
  pbr_albedo_tileable: texture({
    "compress/mode": 2,
    "compress/high_quality": false,
    "compress/normal_map": 0,
    "compress/channel_pack": 0, // sRGB Friendly
    "mipmaps/generate": true,
    "process/fix_alpha_border": false,
    "process/size_limit": 2048,
    "detect_3d/compress_to": 1,
  }),

  pbr_normal: texture({
    "compress/mode": 2,
    "compress/high_quality": false,
    "compress/normal_map": 1, // Enable
    "compress/channel_pack": 1, // Optimized (RG only)
    "mipmaps/generate": true,
    "process/fix_alpha_border": false,
    "process/normal_map_invert_y": false,
    "process/size_limit": 2048,
    "detect_3d/compress_to": 1,
  }),

  pbr_linear: texture({
    "compress/mode": 2,
    "compress/high_quality": false,
    "compress/normal_map": 2, // Disabled
    "compress/channel_pack": 0,
    "mipmaps/generate": true,
    "roughness/mode": 0,
    "process/fix_alpha_border": false,
    "process/size_limit": 2048,
    "detect_3d/compress_to": 1,
  }),

  // --- Panorama / skybox ---
  panorama: texture({
    "compress/mode": 2,
    "compress/high_quality": false,
    "compress/hdr_compression": 2,
    "compress/normal_map": 2,
    "compress/channel_pack": 0,
    "mipmaps/generate": true,
    "process/fix_alpha_border": false,
    "process/hdr_clamp_exposure": true,
    "process/size_limit": 2048,
    "detect_3d/compress_to": 1,
  }),

  // --- Fonts ---
  font_ttf: font({}),

  font_msdf: font({
    "Rendering/multichannel_signed_distance_field": true,
    "Rendering/hinting": 0,
    "Rendering/subpixel_positioning": 0,
  }),

  // --- Audio ---
  audio_wav_sfx: {
    importer: "wav",
    type: "AudioStreamWAV",
    params: {
      "force/8_bit": false,
      "force/mono": true,
      "force/max_rate": true,
      "force/max_rate_hz": 22050,
      "edit/trim": true,
      "edit/normalize": true,
      "edit/loop_mode": 0,
      "edit/loop_begin": 0,
      "edit/loop_end": -1,
      "compress/mode": 2,
    },
  },

  audio_wav_music: {
    importer: "wav",
    type: "AudioStreamWAV",
    params: {
      "force/8_bit": false,
      "force/mono": false,
      "force/max_rate": true,
      "force/max_rate_hz": 44100,
      "edit/trim": false,
      "edit/normalize": false,
      "edit/loop_mode": 1,
      "edit/loop_begin": 0,
      "edit/loop_end": -1,
      "compress/mode": 2,
    },
  },

  audio_ogg_music: {
    importer: "oggvorbisstr",
    type: "AudioStreamOggVorbis",
    params: {
      loop: true,
      loop_offset: 0.0,
      bpm: 0.0,
      beat_count: 0,
      bar_beats: 4,
    },
  },

  // --- glTF (forward-compat) ---
  gltf_model: {
    importer: "scene",
    type: "PackedScene",
    forward_compat: true,
    params: {
      "nodes/root_type": "",
      "nodes/root_name": "",
      "nodes/apply_root_scale": true,
      "nodes/root_scale": 1.0,
      "meshes/ensure_tangents": true,
      "meshes/generate_lods": true,
      "meshes/create_shadow_meshes": true,
      "meshes/light_baking": 1,
      "meshes/lightmap_texel_size": 0.2,
      "meshes/force_disable_compression": false,
      "skins/use_named_skins": true,
      "animation/import": true,
      "animation/fps": 30,
      "animation/trimming": false,
      "animation/remove_immutable_tracks": true,
      "import_script/path": "",
    },
  },
};

// ---------------------------------------------------------------------------
// Auto-detect rules (mirrors _SUFFIX_RULES + _DIR_RULES from presets.py)
// Order matters: most-specific first.
// ---------------------------------------------------------------------------

/** @type {Array<[string, string]>} */
const SUFFIX_RULES = [
  ["_normal", "pbr_normal"],
  ["_norm", "pbr_normal"],
  ["_nrm", "pbr_normal"],
  ["_roughness", "pbr_linear"],
  ["_rough", "pbr_linear"],
  ["_metal", "pbr_linear"],
  ["_metallic", "pbr_linear"],
  ["_height", "pbr_linear"],
  ["_ao", "pbr_linear"],
  // Packed occlusion/roughness/metallic. Data, not colour — it MUST import linear
  // (sRGB decode would skew every channel). Absent until now, so a packed ORM map
  // from any source imported with the wrong flags.
  ["_orm", "pbr_linear"],
  ["_albedo", "pbr_albedo_tileable"],
  ["_diffuse", "pbr_albedo_tileable"],
  ["_basecolor", "pbr_albedo_tileable"],
  ["_color", "pbr_albedo_tileable"],
  ["_ui", "ui_sprite"],
  ["_icon", "ui_sprite"],
  ["_bg", "ui_background"],
  ["_background", "ui_background"],
  ["_pixel", "2d_sprite_pixel"],
  ["_portrait", "portrait"],
  ["_panorama", "panorama"],
  ["_skybox", "panorama"],
];

/** @type {Array<[string, string]>} */
const DIR_RULES = [
  ["icons/", "ui_sprite"],
  ["backgrounds/", "ui_background"],
  ["ui_backgrounds/", "ui_background"],
  ["menu_bg/", "ui_background"],
  ["ui/", "ui_sprite"],
  ["pixel/", "2d_sprite_pixel"],
  ["portraits/", "portrait"],
  ["tiles/", "pbr_albedo_tileable"],
  ["pbr/", "pbr_albedo_tileable"],
];

/** Set of image extensions that go through texture classification. */
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg", ".exr", ".hdr"]);

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Classify an asset file path into a preset name.
 * Rules (in order):
 *   1. Extension  -> font / audio / scene presets
 *   2. Filename stem suffix (e.g. _normal, _ui)
 *   3. Parent directory segment (e.g. icons/, tiles/)
 *   4. Default: "2d_sprite_smooth"
 *
 * @param {string} assetPath
 * @returns {string} preset name
 */
export function classifyAsset(assetPath) {
  // Normalise to forward slashes for consistent dir-rule matching
  const normalised = assetPath.replace(/\\/g, "/");
  const ext = extname(normalised).toLowerCase();
  const stem = basename(normalised, ext).toLowerCase();
  // partsLower is the full path in lower-case with forward slashes
  const partsLower = normalised.toLowerCase();

  // Rule 1: extension-based
  if (ext === ".ttf" || ext === ".otf" || ext === ".woff" || ext === ".woff2") return "font_ttf";
  if (ext === ".wav") return "audio_wav_sfx";
  if (ext === ".ogg") return "audio_ogg_music";
  if (ext === ".gltf" || ext === ".glb") return "gltf_model";

  if (!IMAGE_EXTS.has(ext)) {
    // Unknown extension – fall back to smooth sprite
    return "2d_sprite_smooth";
  }

  // Rule 2: filename suffix rules
  for (const [suffix, preset] of SUFFIX_RULES) {
    if (stem.endsWith(suffix)) return preset;
  }

  // Rule 3: directory rules
  for (const [needle, preset] of DIR_RULES) {
    if (partsLower.includes(needle)) return preset;
  }

  // Rule 4: default
  return "2d_sprite_smooth";
}

/**
 * Return the preset descriptor for a given kind name.
 * Also accepts the alias "smooth_sprite" -> "2d_sprite_smooth" and
 * "pixel_sprite" -> "2d_sprite_pixel" for backwards compatibility.
 *
 * @param {string} kind
 * @returns {{ importer: string, type: string, params: Record<string, unknown> }}
 */
export function presetFor(kind) {
  // Convenience aliases matching test spec wording
  const alias =
    kind === "smooth_sprite"
      ? "2d_sprite_smooth"
      : kind === "pixel_sprite"
        ? "2d_sprite_pixel"
        : kind;
  const p = PRESETS[alias];
  if (!p) throw new Error(`Unknown preset: "${kind}"`);
  return p;
}

// ---------------------------------------------------------------------------
// INI value serialiser (Godot .import dialect)
// ---------------------------------------------------------------------------

/**
 * Serialise a JavaScript value to Godot .import INI format:
 *   boolean -> true / false
 *   number  -> decimal (floats keep at least one decimal place)
 *   string  -> "quoted"
 *   Array   -> [a, b, c]  (recursive)
 *   null    -> null
 *
 * @param {unknown} v
 * @returns {string}
 */
function godotValue(v) {
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    // Floats should have a decimal point; integers stay as integers
    if (Number.isInteger(v)) return String(v);
    // Format to avoid scientific notation
    const s = v.toFixed(Math.max(1, (String(v).split(".")[1] ?? "").length));
    return s;
  }
  if (typeof v === "string") return `"${v}"`;
  if (Array.isArray(v)) return `[${v.map(godotValue).join(", ")}]`;
  // object/dict (not used in current presets but keeping faithful)
  return JSON.stringify(v);
}

// ---------------------------------------------------------------------------
// Render + write
// ---------------------------------------------------------------------------

/**
 * Render a full Godot .import INI string.
 *
 * @param {string} assetPath  - path of the source asset (written into [remap] path=)
 * @param {string} kind       - preset name (passed through presetFor)
 * @returns {string}
 */
export function renderImport(assetPath, kind) {
  const preset = presetFor(kind);
  // Normalise path separators
  const normPath = assetPath.replace(/\\/g, "/");

  const lines = [];
  lines.push("[remap]");
  lines.push("");
  lines.push(`importer="${preset.importer}"`);
  lines.push(`type="${preset.type}"`);
  lines.push(`path="${normPath}"`);
  lines.push("");
  lines.push("[params]");
  lines.push("");

  for (const [key, val] of Object.entries(preset.params)) {
    lines.push(`${key}=${godotValue(val)}`);
  }

  return lines.join("\n") + "\n";
}

/**
 * Classify the asset at assetPath, then write the sidecar <assetPath>.import.
 *
 * @param {string} assetPath
 */
export function writeImport(assetPath) {
  const kind = classifyAsset(assetPath);
  const content = renderImport(assetPath, kind);
  const outPath = assetPath + ".import";
  writeFileSync(outPath, content, "utf8");
  return outPath;
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const arg = process.argv[2];
  if (!arg) {
    console.error("Usage: node jen-import-presets.mjs <assetPath>");
    process.exit(1);
  }
  const written = writeImport(arg);
  console.log(`Written: ${written}`);
}
