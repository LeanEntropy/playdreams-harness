import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyAsset, PRESETS, presetFor, renderImport } from "./jen-import-presets.mjs";

test("classifyAsset detects normal maps and ui sprites", () => {
  assert.equal(classifyAsset("art/rock_normal.png"), "pbr_normal");
  assert.equal(classifyAsset("art/icons/sword.png"), "ui_sprite");
  assert.equal(classifyAsset("art/font/Inter.ttf"), "font_ttf");
});

test("renderImport emits a [remap] importer block for textures", () => {
  const ini = renderImport("art/hero.png", "smooth_sprite");
  assert.match(ini, /\[remap\]/);
  assert.match(ini, /importer="texture"/);
});

// Fidelity assertion 1: pbr_albedo_tileable is sRGB-friendly (channel_pack=0)
// while pbr_normal uses optimised linear channel pack (channel_pack=1).
test("fidelity: pbr_albedo is sRGB-friendly, pbr_normal is linear-channel-packed", () => {
  const albedo = presetFor("pbr_albedo_tileable");
  const normal = presetFor("pbr_normal");
  // channel_pack=0 => sRGB Friendly (used for albedo)
  assert.equal(albedo.params["compress/channel_pack"], 0);
  // channel_pack=1 => Optimized / RG only (used for normals, linear data)
  assert.equal(normal.params["compress/channel_pack"], 1);
  // normal map importer hint must be set
  assert.equal(normal.params["compress/normal_map"], 1);
});

// Fidelity assertion 2: pixel sprite uses size_limit=0 (no clamp); smooth sprite
// uses the default size_limit=2048.  This also locks the pixel-art "no-clamp" rule.
test("fidelity: pixel_sprite has no size clamp; smooth_sprite has 2048 clamp", () => {
  const pixel = presetFor("2d_sprite_pixel");
  const smooth = presetFor("2d_sprite_smooth");
  assert.equal(pixel.params["process/size_limit"], 0);
  assert.equal(smooth.params["process/size_limit"], 2048);
});

// --- Additional coverage ---

test("classifyAsset: extension rules (font, wav, ogg, gltf)", () => {
  assert.equal(classifyAsset("sounds/boom.wav"), "audio_wav_sfx");
  assert.equal(classifyAsset("music/theme.ogg"), "audio_ogg_music");
  assert.equal(classifyAsset("models/character.glb"), "gltf_model");
  assert.equal(classifyAsset("fonts/NotoSans.otf"), "font_ttf");
});

test("classifyAsset: suffix rules", () => {
  assert.equal(classifyAsset("art/wall_roughness.png"), "pbr_linear");
  assert.equal(classifyAsset("art/wall_metal.png"), "pbr_linear");
  assert.equal(classifyAsset("art/wall_albedo.png"), "pbr_albedo_tileable");
  assert.equal(classifyAsset("art/wall_bg.png"), "ui_background");
  assert.equal(classifyAsset("art/btn_icon.png"), "ui_sprite");
  assert.equal(classifyAsset("art/hero_pixel.png"), "2d_sprite_pixel");
  assert.equal(classifyAsset("art/hero_portrait.png"), "portrait");
  assert.equal(classifyAsset("art/sky_panorama.png"), "panorama");
  assert.equal(classifyAsset("art/sky_skybox.png"), "panorama");
});

test("classifyAsset: directory rules", () => {
  assert.equal(classifyAsset("art/ui/button.png"), "ui_sprite");
  assert.equal(classifyAsset("art/backgrounds/menu.png"), "ui_background");
  assert.equal(classifyAsset("art/pixel/hero.png"), "2d_sprite_pixel");
  assert.equal(classifyAsset("art/portraits/npc.png"), "portrait");
  assert.equal(classifyAsset("art/tiles/grass.png"), "2d_sprite_smooth");
  assert.equal(classifyAsset("art/pbr/stone.png"), "pbr_albedo_tileable");
});

test("classifyAsset: default fallback for unknown image", () => {
  assert.equal(classifyAsset("art/hero.png"), "2d_sprite_smooth");
});

test("presetFor returns correct importer and type for font", () => {
  const p = presetFor("font_ttf");
  assert.equal(p.importer, "font_data_dynamic");
  assert.equal(p.type, "FontFile");
});

test("presetFor returns correct importer and type for audio_ogg_music", () => {
  const p = presetFor("audio_ogg_music");
  assert.equal(p.importer, "oggvorbisstr");
  assert.equal(p.type, "AudioStreamOggVorbis");
});

test("presetFor throws on unknown kind", () => {
  assert.throws(() => presetFor("nonexistent_kind"), /Unknown preset/);
});

test("renderImport: font uses font_data_dynamic importer in remap", () => {
  const ini = renderImport("fonts/Inter.ttf", "font_ttf");
  assert.match(ini, /\[remap\]/);
  assert.match(ini, /importer="font_data_dynamic"/);
});

test("renderImport: audio uses wav importer in remap", () => {
  const ini = renderImport("sfx/boom.wav", "audio_wav_sfx");
  assert.match(ini, /importer="wav"/);
});

test("renderImport: has [params] section", () => {
  const ini = renderImport("art/hero.png", "2d_sprite_smooth");
  assert.match(ini, /\[params\]/);
});

// `path` is Godot's own field; the source path there hangs `--import` (4.6 and 4.8).
test("renderImport never writes a path, and keeps a uid it is given", () => {
  assert.doesNotMatch(renderImport("art/hero.png", "smooth_sprite"), /^path=/m);
  assert.match(renderImport("a.png", "ui_sprite", { uid: "uid://abc" }), /^uid="uid:\/\/abc"$/m);
});

test("classifyAsset matches whole folder names, not substrings", () => {
  assert.equal(classifyAsset("art/projectiles/arrow.png"), "2d_sprite_smooth");
  assert.equal(classifyAsset("gui/x.png"), "2d_sprite_smooth");
  assert.equal(classifyAsset("art\\ui\\x.png"), "ui_sprite");
  assert.equal(classifyAsset("art/backgrounds/ui/x.png"), "ui_sprite"); // the nearest folder
});

test("classifyAsset: _color and _normal need more than the suffix", () => {
  assert.equal(classifyAsset("art/hero_color.png"), "2d_sprite_smooth");
  assert.equal(classifyAsset("art/pbr/brick_color.png"), "pbr_albedo_tileable");
  assert.equal(classifyAsset("art/Bricks076_1K-JPG_Color.jpg"), "pbr_albedo_tileable");
  assert.equal(classifyAsset("art/button_normal.png"), "ui_sprite");
  assert.equal(classifyAsset("art/ui/panel_normal.png"), "ui_sprite");
  assert.equal(classifyAsset("art/ui/menu_bg.png"), "ui_background");
});

test("classifyAsset: only music loops, in every audio format", () => {
  for (const ext of ["wav", "ogg", "mp3"]) {
    assert.equal(classifyAsset(`music/a.${ext}`), `audio_${ext}_music`);
    assert.equal(classifyAsset(`audio/boss_bgm.${ext}`), `audio_${ext}_music`);
    assert.equal(classifyAsset(`sfx/click.${ext}`), `audio_${ext}_sfx`);
  }
  assert.equal(presetFor("audio_wav_music").params["edit/loop_mode"], 2); // 1 is Disabled
  assert.equal(presetFor("audio_ogg_sfx").params.loop, false);
  assert.equal(presetFor("audio_mp3_sfx").importer, "mp3");
});

// The keys real Godot 4.6 AND 4.8 write for each importer (from sidecars both generated). Godot
// drops an unknown key silently, so a preset may use nothing else.
const GODOT_KEYS = {
  texture:
    "compress/mode compress/high_quality compress/lossy_quality compress/uastc_level compress/rdo_quality_loss compress/hdr_compression compress/normal_map compress/channel_pack mipmaps/generate mipmaps/limit roughness/mode roughness/src_normal process/channel_remap/red process/channel_remap/green process/channel_remap/blue process/channel_remap/alpha process/fix_alpha_border process/premult_alpha process/normal_map_invert_y process/hdr_as_srgb process/hdr_clamp_exposure process/size_limit detect_3d/compress_to",
  font_data_dynamic:
    "antialiasing generate_mipmaps disable_embedded_bitmaps multichannel_signed_distance_field msdf_pixel_range msdf_size allow_system_fallback force_autohinter modulate_color_glyphs hinting subpixel_positioning keep_rounding_remainders oversampling fallbacks compress preload language_support script_support opentype_features",
  wav: "force/8_bit force/mono force/max_rate force/max_rate_hz edit/trim edit/normalize edit/loop_mode edit/loop_begin edit/loop_end compress/mode",
  oggvorbisstr: "loop loop_offset bpm beat_count bar_beats",
  mp3: "loop loop_offset bpm beat_count bar_beats",
  scene:
    "nodes/root_type nodes/root_name nodes/root_script nodes/apply_root_scale nodes/root_scale nodes/import_as_skeleton_bones nodes/use_name_suffixes nodes/use_node_type_suffixes meshes/ensure_tangents meshes/generate_lods meshes/create_shadow_meshes meshes/light_baking meshes/lightmap_texel_size meshes/force_disable_compression skins/use_named_skins animation/import animation/fps animation/trimming animation/remove_immutable_tracks animation/import_rest_as_RESET import_script/path",
};
test("every preset writes only keys Godot itself writes", () => {
  const kinds = Object.keys(PRESETS);
  assert.ok(kinds.length >= 18);
  for (const kind of kinds) {
    const text = renderImport("a/x.bin", kind);
    const keys = [...text.split("[params]")[1].matchAll(/^([^=\n]+)=/gm)].map((m) => m[1]);
    const known = new Set(GODOT_KEYS[presetFor(kind).importer].split(" "));
    assert.deepEqual(
      keys.filter((k) => !known.has(k)),
      [],
      kind,
    );
  }
  assert.match(renderImport("a/x.svg", "ui_sprite"), /^svg\/scale=/m);
});

// A packed ORM (occlusion/roughness/metallic) is DATA, not colour: importing it
// with an sRGB decode skews every channel. `_orm` was absent from the suffix
// table, so every packed ORM map — baked or external — imported wrong.
test("classifyAsset routes a packed _orm map to the linear PBR preset", () => {
  assert.equal(classifyAsset("art/surfaces/stone_orm.png"), "pbr_linear");
  assert.equal(classifyAsset("art/surfaces/stone_roughness.png"), "pbr_linear");
  // and it is genuinely the DATA preset, not the colour one
  assert.notEqual(classifyAsset("art/surfaces/stone_orm.png"), classifyAsset("a/x_albedo.png"));
  assert.equal(presetFor("pbr_linear").params["process/hdr_as_srgb"], false);
  assert.match(renderImport("art/surfaces/stone_orm.png", "pbr_linear"), /compress\/normal_map=2/);
});
