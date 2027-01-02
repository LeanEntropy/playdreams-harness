// G1: pure Godot export scope. Fixture = example-game's three presets, copied as text.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GODOT_IMPORTABLE,
  godotIncluded,
  godotIncludedAny,
  PLATFORM_TARGET,
  parseExportPresets,
  selectPresets,
} from "./art-build-scope-godot.mjs";

const COZY = `[runnable_presets]

Web="Web"
Android="Android"
iOS="iOS"

[preset.0]

name="Web"
platform="Web"
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter="data/credits.md"
exclude_filter="tools/*, tests/*, addons/gut/*, addons/godotx_firebase/*, assets/art/tiles/*/_raw/*, ios/plugins/*, config/gameanalytics_secrets.tres, config/gameanalytics_ios_secrets.tres, google-services.json, assets/art/vfx/match/spec.json, assets/art/ui/themes/theme.manifest.json, assets/art/ui/hud/hud-layout-spec.json, assets/ui/skins/*/skin.spec.json"
export_path=""
patches=PackedStringArray()

[preset.0.options]

custom_template/debug=""

[preset.1]

name="Android"
platform="Android"
export_filter="all_resources"
include_filter="data/credits.md"
exclude_filter="tools/*, tests/*, addons/gut/*, addons/godotx_firebase/*, assets/art/tiles/*/_raw/*, ios/plugins/*, assets/art/vfx/match/spec.json, assets/art/ui/themes/theme.manifest.json, assets/art/ui/hud/hud-layout-spec.json, assets/ui/skins/*/skin.spec.json"

[preset.1.options]

gradle_build/use_gradle_build=true

[preset.2]

name="iOS"
platform="iOS"
export_filter="all_resources"
include_filter="data/credits.md"
exclude_filter="tools/*, tests/*, addons/gut/*, addons/godotx_firebase/*, assets/art/tiles/*/_raw/*, ios/plugins/*, assets/art/vfx/match/spec.json, assets/art/ui/themes/theme.manifest.json, assets/art/ui/hud/hud-layout-spec.json, assets/ui/skins/*/skin.spec.json, scenes/debug/*"

[preset.2.options]

application/bundle_identifier="x"
`;

const presets = parseExportPresets(COZY);
const byName = Object.fromEntries(presets.map((p) => [p.name, p]));
const TARGETS = ["web", "android", "ios"];

function preset(fields) {
  return {
    name: "P",
    platform: "Web",
    exportFilter: "all_resources",
    include: [],
    exclude: [],
    files: [],
    ...fields,
  };
}

test("parses the three example-game presets", () => {
  assert.deepEqual(
    presets.map((p) => [p.name, p.platform, p.exportFilter]),
    [
      ["Web", "Web", "all_resources"],
      ["Android", "Android", "all_resources"],
      ["iOS", "iOS", "all_resources"],
    ],
  );
  assert.deepEqual(byName.Web.include, ["data/credits.md"]);
  assert.equal(byName.iOS.exclude.at(-1), "scenes/debug/*");
  assert.equal(byName.Web.exclude.length, 13);
  assert.deepEqual(byName.Web.files, []);
});

test("parses export_files and strips res://", () => {
  const [p] = parseExportPresets(
    '[preset.0]\nname="S"\nplatform="Web"\nexport_filter="scenes"\nexport_files=PackedStringArray("res://scenes/main.tscn", "res://ui/menu.tscn")\n',
  );
  assert.deepEqual(p.files, ["scenes/main.tscn", "ui/menu.tscn"]);
  assert.equal(p.exportFilter, "scenes");
});

test("tile _raw art is excluded with the token named", () => {
  for (const p of presets) {
    const r = godotIncluded(p, "assets/art/tiles/x/_raw/a.png", {});
    assert.equal(r.included, false);
    assert.match(r.reason, /assets\/art\/tiles\/\*\/_raw\/\*/);
  }
  const any = godotIncludedAny(
    selectPresets(presets, TARGETS),
    "assets/art/tiles/x/_raw/a.png",
    {},
  );
  assert.equal(any.included, false);
  assert.deepEqual(any.presets, []);
});

test("scenes/debug is excluded for iOS only, so included overall", () => {
  assert.equal(godotIncluded(byName.iOS, "scenes/debug/a.png", {}).included, false);
  assert.equal(godotIncluded(byName.Web, "scenes/debug/a.png", {}).included, true);
  const any = godotIncludedAny(selectPresets(presets, TARGETS), "scenes/debug/a.png", {});
  assert.equal(any.included, true);
  assert.deepEqual(any.presets, ["Web", "Android"]);
  assert.match(any.reasons.iOS, /scenes\/debug\/\*/);
});

test("include_filter adds a non-resource file", () => {
  const r = godotIncluded(byName.Web, "data/credits.md", {});
  assert.equal(r.included, true);
  assert.match(r.reason, /include_filter/);
  assert.equal(godotIncluded(byName.Web, "data/other.md", {}).included, false);
});

test("mp4 has no importer: excluded unless include_filter names it", () => {
  assert.equal(GODOT_IMPORTABLE.has("mp4"), false);
  assert.equal(GODOT_IMPORTABLE.has("ogv"), true);
  const r = godotIncluded(byName.Web, "a.mp4", {});
  assert.equal(r.included, false);
  assert.match(r.reason, /importer/);
  assert.equal(godotIncluded(preset({ include: ["*.mp4"] }), "a.mp4", {}).included, true);
});

test("exclude beats include", () => {
  const p = preset({ include: ["*.mp4"], exclude: ["clips/*"] });
  const r = godotIncluded(p, "clips/a.mp4", {});
  assert.equal(r.included, false);
  assert.match(r.reason, /clips\/\*/);
  assert.equal(
    godotIncluded(preset({ exclude: ["data/*"] }), "data/credits.md", {}).included,
    false,
  );
});

test("never-in-game facts win over every filter", () => {
  const p = preset({ include: ["*"] });
  assert.equal(godotIncluded(p, "art/a.png", { gdignored: true }).included, false);
  assert.equal(godotIncluded(p, ".godot/imported/a.png", {}).included, false);
  assert.equal(godotIncluded(p, "art/a.png", { importer: "skip" }).included, false);
  assert.equal(godotIncluded(p, "../outside/a.png", {}).included, false);
  assert.equal(godotIncluded(p, "art/a.png", { importer: "texture" }).included, true);
  assert.equal(godotIncluded(preset({}), "art/new.png", {}).included, true); // no .import yet
});

test("importable fact overrides the extension guess", () => {
  assert.equal(godotIncluded(preset({}), "art/a.xyz", { importable: true }).included, true);
  assert.equal(godotIncluded(preset({}), "art/a.png", { importable: false }).included, false);
});

test("scenes mode: listed files plus injected deps only", () => {
  const graph = {
    "scenes/main.tscn": ["art/hero.png", "scenes/sub.tscn"],
    "scenes/sub.tscn": ["art/bg.png"],
  };
  const deps = (rel) => graph[rel] ?? [];
  const p = preset({ exportFilter: "scenes", files: ["scenes/main.tscn"] });
  for (const rel of ["scenes/main.tscn", "art/hero.png", "scenes/sub.tscn", "art/bg.png"])
    assert.equal(godotIncluded(p, rel, { deps }).included, true, rel);
  assert.equal(godotIncluded(p, "art/unused.png", { deps }).included, false);
  assert.equal(godotIncluded(p, "art/hero.png", {}).included, false); // no deps injected
  const r = preset({ exportFilter: "resources", files: ["data/a.tres"] });
  assert.equal(godotIncluded(r, "data/a.tres", {}).included, true);
});

test("exclude mode: all resources minus listed files and their exclusive deps", () => {
  const graph = {
    "scenes/dev.tscn": ["art/dev.png", "art/shared.png"],
    "scenes/main.tscn": ["art/shared.png"],
  };
  const rev = {
    "art/dev.png": ["scenes/dev.tscn"],
    "art/shared.png": ["scenes/dev.tscn", "scenes/main.tscn"],
  };
  const facts = { deps: (rel) => graph[rel] ?? [], dependents: (rel) => rev[rel] ?? [] };
  const p = preset({ exportFilter: "exclude", files: ["scenes/dev.tscn"] });
  assert.equal(godotIncluded(p, "scenes/dev.tscn", facts).included, false);
  assert.equal(godotIncluded(p, "art/dev.png", facts).included, false);
  assert.equal(godotIncluded(p, "art/shared.png", facts).included, true);
  assert.equal(godotIncluded(p, "art/other.png", facts).included, true);
});

test("filters are case-insensitive and * spans /", () => {
  assert.equal(
    godotIncluded(preset({ exclude: ["ART/*"] }), "art/deep/er/a.png", {}).included,
    false,
  );
  assert.equal(
    godotIncluded(preset({ exclude: ["tools/*"] }), "dev/tools/a.png", {}).included,
    true,
  );
  assert.equal(godotIncluded(preset({ include: ["*.MP4"] }), "x/y/a.mp4", {}).included, true);
});

test("platform mapping and the all-presets fallback", () => {
  assert.deepEqual(PLATFORM_TARGET, { Web: "web", Android: "android", iOS: "ios" });
  assert.deepEqual(
    selectPresets(presets, ["android"]).map((p) => p.name),
    ["Android"],
  );
  assert.deepEqual(
    selectPresets(presets, ["web", "ios"]).map((p) => p.name),
    ["Web", "iOS"],
  );
  assert.equal(selectPresets(presets, []).length, 3);
  assert.equal(selectPresets(presets, undefined).length, 3);
  assert.equal(selectPresets(presets, ["windows"]).length, 3);
  const only = selectPresets(presets, ["ios"]);
  assert.equal(godotIncludedAny(only, "scenes/debug/a.png", {}).included, false);
});

test("garbage text parses to no presets", () => {
  assert.deepEqual(parseExportPresets(""), []);
  assert.deepEqual(parseExportPresets(null), []);
  assert.equal(godotIncludedAny([], "a.png", {}).included, false);
});
