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
 *      node jen-import-presets.mjs --repair <gameDir>   rewrite the sidecars older versions broke
 *
 * Every param key and enum value is the one Godot 4.6 and 4.8 write themselves (checked against
 * sidecars from both; jen-import-presets.test.mjs pins the key sets). Godot drops an unknown key
 * without a word, so a misspelt one is a preset that silently does nothing.
 */

import "./lib/script-run.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { repairSidecars } from "./lib/import-sidecar.mjs";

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

// No "Rendering/" prefix: the import dock shows that as a group title, the file has the bare key.
/** @type {Record<string, unknown>} */
const FONT_BASE = {
  antialiasing: 1,
  generate_mipmaps: false,
  disable_embedded_bitmaps: true,
  multichannel_signed_distance_field: false,
  msdf_pixel_range: 8,
  msdf_size: 48,
  allow_system_fallback: true,
  force_autohinter: false,
  modulate_color_glyphs: false,
  hinting: 1,
  subpixel_positioning: 1,
  keep_rounding_remainders: true,
  oversampling: 0.0,
  compress: true,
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
export const PRESETS = {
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
    multichannel_signed_distance_field: true,
    hinting: 0,
    subpixel_positioning: 0,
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
      "edit/loop_mode": 2, // 0 detect from WAV, 1 disabled, 2 forward, 3 ping-pong, 4 backward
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

  audio_ogg_sfx: {
    importer: "oggvorbisstr",
    type: "AudioStreamOggVorbis",
    params: { loop: false, loop_offset: 0.0, bpm: 0.0, beat_count: 0, bar_beats: 4 },
  },

  audio_mp3_music: {
    importer: "mp3",
    type: "AudioStreamMP3",
    params: { loop: true, loop_offset: 0.0, bpm: 0.0, beat_count: 0, bar_beats: 4 },
  },

  audio_mp3_sfx: {
    importer: "mp3",
    type: "AudioStreamMP3",
    params: { loop: false, loop_offset: 0.0, bpm: 0.0, beat_count: 0, bar_beats: 4 },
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
  ["_ui", "ui_sprite"],
  ["_icon", "ui_sprite"],
  ["_bg", "ui_background"],
  ["_background", "ui_background"],
  ["_pixel", "2d_sprite_pixel"],
  ["_portrait", "portrait"],
  ["_panorama", "panorama"],
  ["_skybox", "panorama"],
];

/** Folder NAME -> preset; compared with whole path segments, the nearest folder first. */
const DIR_RULES = {
  icons: "ui_sprite",
  backgrounds: "ui_background",
  ui_backgrounds: "ui_background",
  menu_bg: "ui_background",
  ui: "ui_sprite",
  pixel: "2d_sprite_pixel",
  portraits: "portrait",
  pbr: "pbr_albedo_tileable",
};

// `_color` is the albedo map of a PBR set (ambientCG: Bricks076_1K-JPG_Color.jpg) but also an
// ordinary sprite name, so it needs a second sign: a material folder, or the set's resolution tag.
const MATERIAL_DIRS = new Set(["pbr", "surfaces", "materials"]);
const RESOLUTION_TAG = /_\d+k[-_]/;
// button_normal.png is a button state, not a normal map.
const UI_STATE = /(?:^|[_-])(?:button|btn|tab|toggle|checkbox|slider)[_-](?:.*[_-])?normal$/;
const MUSIC_WORDS = new Set(["music", "bgm", "soundtrack", "ost"]);

/** Set of image extensions that go through texture classification. */
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg", ".exr", ".hdr"]);

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Classify an asset file path into a preset name.
 * Rules (in order):
 *   1. Extension  -> font / audio / scene presets
 *   2. Filename stem suffix (e.g. _normal, _ui); inside a UI folder a map suffix is just a name
 *   3. Nearest parent folder with a rule (e.g. icons/, pbr/)
 *   4. Default: "2d_sprite_smooth"
 *
 * @param {string} assetPath
 * @returns {string} preset name
 */
export function classifyAsset(assetPath) {
  // Folders above the working directory say nothing about the asset.
  const local = isAbsolute(assetPath) ? relative(process.cwd(), assetPath) : assetPath;
  const normalised = local.replace(/\\/g, "/").toLowerCase();
  const ext = extname(normalised);
  const stem = basename(normalised, ext);
  const dirs = normalised.split("/").slice(0, -1).reverse();

  // Rule 1: extension-based
  if (ext === ".ttf" || ext === ".otf" || ext === ".woff" || ext === ".woff2") return "font_ttf";
  if (ext === ".wav" || ext === ".ogg" || ext === ".mp3") {
    // Only music loops: a looping click never stops.
    const isMusic = [...dirs, ...stem.split(/[^a-z0-9]+/)].some((w) => MUSIC_WORDS.has(w));
    return `audio_${ext.slice(1)}_${isMusic ? "music" : "sfx"}`;
  }
  if (ext === ".gltf" || ext === ".glb") return "gltf_model";

  if (!IMAGE_EXTS.has(ext)) {
    // Unknown extension – fall back to smooth sprite
    return "2d_sprite_smooth";
  }

  // Rule 2: filename suffix rules
  const dir = dirs.find((d) => Object.hasOwn(DIR_RULES, d));
  const byDir = dir && DIR_RULES[dir];
  const bySuffix = SUFFIX_RULES.find(([suffix]) => stem.endsWith(suffix))?.[1];
  if (UI_STATE.test(stem)) return "ui_sprite";
  if (bySuffix && !(byDir === "ui_sprite" && bySuffix.startsWith("pbr_"))) return bySuffix;
  if (
    stem.endsWith("_color") &&
    (RESOLUTION_TAG.test(stem) || dirs.some((d) => MATERIAL_DIRS.has(d)))
  )
    return "pbr_albedo_tileable";

  // Rule 3: directory rules
  if (byDir) return byDir;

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
 * Render a Godot .import INI string: the importer and its params, nothing else. `path` under
 * [remap] is Godot's own field (the imported file under res://.godot/imported/); Godot fills it, the
 * uid and [deps] on its first import. Writing the source path there hangs `--import` for good.
 *
 * @param {string} assetPath  - path of the source asset (its extension selects the svg-only params)
 * @param {string} kind       - preset name (passed through presetFor)
 * @param {{ uid?: string }} [o] - an existing sidecar's uid, kept so uid:// references survive
 * @returns {string}
 */
export function renderImport(assetPath, kind, { uid } = {}) {
  const preset = presetFor(kind);
  const isSvg = extname(assetPath).toLowerCase() === ".svg";

  const lines = [];
  lines.push("[remap]");
  lines.push("");
  lines.push(`importer="${preset.importer}"`);
  lines.push(`type="${preset.type}"`);
  if (uid) lines.push(`uid="${uid}"`);
  lines.push("");
  lines.push("[params]");
  lines.push("");

  for (const [key, val] of Object.entries(preset.params)) {
    if (!isSvg && /^(?:svg|editor)\//.test(key)) continue;
    lines.push(`${key}=${godotValue(val)}`);
  }

  return lines.join("\n") + "\n";
}

/** The sidecar text for an asset by its own classification (the sidecar repair's `render`). */
export const renderFor = (assetPath) => renderImport(assetPath, classifyAsset(assetPath));

/**
 * Classify the asset at assetPath, then write the sidecar <assetPath>.import.
 *
 * @param {string} assetPath
 */
export function writeImport(assetPath) {
  const outPath = assetPath + ".import";
  const old = existsSync(outPath) ? readFileSync(outPath, "utf8") : "";
  const uid = /^uid="(uid:\/\/[^"]+)"/m.exec(old)?.[1];
  writeFileSync(outPath, renderImport(assetPath, classifyAsset(assetPath), { uid }), "utf8");
  return outPath;
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const arg = process.argv[2];
  if (!arg || (arg === "--repair" && !process.argv[3])) {
    console.error("Usage: node jen-import-presets.mjs <assetPath> | --repair <gameDir>");
    process.exit(1);
  }
  if (arg === "--repair") {
    const fixed = repairSidecars(process.argv[3], { render: renderFor });
    for (const f of fixed) console.log(`Repaired: ${f}`);
    console.log(`${fixed.length} broken .import sidecar(s) repaired`);
  } else console.log(`Written: ${writeImport(arg)}`);
}
