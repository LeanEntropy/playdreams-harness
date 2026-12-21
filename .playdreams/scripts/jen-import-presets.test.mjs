import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyAsset, presetFor, renderImport } from "./jen-import-presets.mjs";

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
  assert.equal(classifyAsset("art/tiles/grass.png"), "pbr_albedo_tileable");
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

test("renderImport: path is encoded in [remap] source", () => {
  const ini = renderImport("art/hero.png", "smooth_sprite");
  assert.match(ini, /path="art\/hero\.png"/);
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
