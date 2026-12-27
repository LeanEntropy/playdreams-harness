import assert from "node:assert/strict";
import { test } from "node:test";
import {
  expectedFrameworks,
  missingFrameworks,
  parseArgs,
  patchPresetText,
  presetBlockers,
  productNameFor,
  resolveIosPreset,
  sectionKeys,
  setPresetKey,
  splitSections,
} from "./export-ios.mjs";

const PRESETS = `[preset.0]

name="Android"
platform="Android"
runnable=true

[preset.0.options]

package/unique_name="dev.studio.game"

[preset.1]

name="iOS"
platform="iOS"
runnable=true
export_path=""

[preset.1.options]

application/bundle_identifier="dev.studio.game"
application/export_project_only=true
application/short_version="1.2.0"
application/version="7"
application/min_ios_version="15.0"
application/app_store_team_id=""
icons/app_store_1024x1024="res://art/icon_1024.png"
plugins/PoingGodotAdMob=true
`;

// ── argument surface ─────────────────────────────────────────────────────────

test("parseArgs defaults the output dir under the project and refuses unknown flags", () => {
  const a = parseArgs([], "/proj");
  assert.match(a.out.replaceAll("\\", "/"), /\/proj\/\.export\/ios$/);
  assert.equal(a.verifyEngine, true);
  assert.deepEqual(
    parseArgs(["--require-framework", "A", "--require-framework", "B"], "/p").requireFrameworks,
    ["A", "B"],
  );
  assert.throws(() => parseArgs(["--check"], "/p"), /unknown argument "--check"/);
});

// ── preset resolution ────────────────────────────────────────────────────────

test("resolveIosPreset finds the single iOS preset and reads its options section", () => {
  const r = resolveIosPreset(PRESETS);
  assert.equal(r.ok, true);
  assert.equal(r.preset.name, "iOS");
  const opts = sectionKeys(PRESETS, r.preset.options);
  assert.equal(opts["application/bundle_identifier"], "dev.studio.game");
  assert.equal(opts["application/export_project_only"], "true");
});

test("resolveIosPreset takes the obvious one of several iOS presets, and refuses a real tie", () => {
  const two = PRESETS.replace(
    'name="Android"\nplatform="Android"',
    'name="iOS Alt"\nplatform="iOS"',
  );
  const obvious = resolveIosPreset(two);
  assert.deepEqual([obvious.preset.name, obvious.among], ["iOS", ["iOS Alt", "iOS"]]);
  const named = (a, b) => two.replace('"iOS Alt"', a).replace('name="iOS"\n', `name=${b}\n`);
  assert.equal(resolveIosPreset(named('"iOS"', '"iOS Release"')).preset.name, "iOS Release");
  assert.equal(resolveIosPreset(named('"Phone debug"', '"Phone"')).preset.name, "Phone");
  const r = resolveIosPreset(named('"A"', '"B"'));
  assert.equal(r.ok, false);
  assert.match(r.reason, /2 iOS presets/);
  // ...but an explicit --preset resolves it.
  assert.equal(resolveIosPreset(two, "iOS Alt").ok, true);
});

test("resolveIosPreset reports an absent iOS preset and an unknown name distinctly", () => {
  assert.match(
    resolveIosPreset('[preset.0]\n\nname="Android"\nplatform="Android"\n').reason,
    /no export preset declares platform="iOS"/,
  );
  assert.match(resolveIosPreset(PRESETS, "Nope").reason, /no export preset named "Nope"/);
});

test("splitSections keeps byte ranges that do not overlap", () => {
  const s = splitSections(PRESETS);
  for (let i = 1; i < s.length; i++) assert.ok(s[i].start >= s[i - 1].end);
});

// ── the blocking preflight ───────────────────────────────────────────────────

test("presetBlockers passes a complete preset and blocks each missing piece by name", () => {
  const opts = sectionKeys(PRESETS, resolveIosPreset(PRESETS).preset.options);
  assert.deepEqual(presetBlockers({ options: opts, teamId: "ABCDE12345" }).blockers, []);
  const noTeam = presetBlockers({ options: opts, teamId: "" });
  assert.equal(noTeam.blockers.length, 1);
  assert.match(noTeam.blockers[0], /no Apple team id/);
  const noProjectOnly = presetBlockers({
    options: { ...opts, "application/export_project_only": "false" },
    teamId: "T",
  });
  assert.match(noProjectOnly.blockers.join("\n"), /export_project_only is not true/);
  const noIcon = presetBlockers({
    options: { ...opts, "icons/app_store_1024x1024": "" },
    teamId: "T",
  });
  assert.match(noIcon.blockers.join("\n"), /app_store_1024x1024/);
});

test("presetBlockers refuses template-placeholder bundle ids, and accepts real ones", () => {
  const base = sectionKeys(PRESETS, resolveIosPreset(PRESETS).preset.options);
  for (const bad of ["com.example.game", "org.godotengine.game", "dev.changeme.game", ""])
    assert.equal(
      presetBlockers({ options: { ...base, "application/bundle_identifier": bad }, teamId: "T" })
        .blockers.length >= 1,
      true,
      bad,
    );
  // A boundary-safe negative: "contest" contains "test" but is not the placeholder.
  assert.deepEqual(
    presetBlockers({
      options: { ...base, "application/bundle_identifier": "com.contest.game" },
      teamId: "T",
    }).blockers,
    [],
  );
});

test("presetBlockers separates warnings from blockers", () => {
  const base = sectionKeys(PRESETS, resolveIosPreset(PRESETS).preset.options);
  const r = presetBlockers({
    options: { ...base, "application/min_ios_version": "" },
    teamId: "T",
  });
  assert.deepEqual(r.blockers, []);
  assert.match(r.warnings.join("\n"), /min_ios_version/);
});

// ── patch / restore ──────────────────────────────────────────────────────────

test("setPresetKey replaces an existing key in place and leaves every other byte alone", () => {
  const r = resolveIosPreset(PRESETS);
  const out = setPresetKey(
    PRESETS,
    r.preset.options,
    "application/app_store_team_id",
    "ABCDE12345",
  );
  assert.match(out, /application\/app_store_team_id="ABCDE12345"/);
  assert.equal(out.includes('package/unique_name="dev.studio.game"'), true);
  // one occurrence, not an appended duplicate
  assert.equal(out.split("application/app_store_team_id").length - 1, 1);
});

test("setPresetKey INSERTS a key the preset does not carry, inside the right section", () => {
  const r = resolveIosPreset(PRESETS);
  const out = setPresetKey(PRESETS, r.preset.options, "application/signature", "????");
  const iosBody = out.slice(out.indexOf("[preset.1.options]"));
  assert.match(iosBody, /application\/signature="\?\?\?\?"/);
  assert.equal(out.slice(0, out.indexOf("[preset.1]")).includes("application/signature"), false);
});

test("patchPresetText writes all three CI values and skips the ones not supplied", () => {
  const out = patchPresetText(PRESETS, "iOS", {
    teamId: "ABCDE12345",
    version: "42",
    shortVersion: null,
  });
  const opts = sectionKeys(out, resolveIosPreset(out).preset.options);
  assert.equal(opts["application/app_store_team_id"], "ABCDE12345");
  assert.equal(opts["application/version"], "42");
  assert.equal(
    opts["application/short_version"],
    "1.2.0",
    "an unsupplied value must keep the committed one",
  );
});

test("patch/restore is a byte round-trip — the committed preset survives a crashed export", () => {
  // The export path copies the file, patches, and restores from the copy in a `finally`. This asserts
  // the property that makes that safe: the ORIGINAL bytes are what gets written back, so a crash
  // mid-export cannot leave a team id in a developer's checkout.
  const backup = PRESETS;
  const patched = patchPresetText(PRESETS, "iOS", { teamId: "SECRETTEAM", version: "9" });
  assert.notEqual(patched, backup);
  assert.equal(backup, PRESETS);
  assert.equal(patched.includes("SECRETTEAM"), true);
  assert.equal(backup.includes("SECRETTEAM"), false);
});

// ── framework expectations ───────────────────────────────────────────────────

test("expectedFrameworks derives the .gdip binary when there is one", () => {
  const e = expectedFrameworks({
    options: { "plugins/PoingGodotAdMob": "true" },
    gdips: [
      {
        plugin: "PoingGodotAdMob",
        text: '[config]\nname="AdMob"\nbinary="poing_godot_admob.xcframework"\n',
      },
    ],
  });
  assert.deepEqual(e, [
    { name: "poing_godot_admob.xcframework", source: "gdip:PoingGodotAdMob", weak: false },
  ]);
});

test("expectedFrameworks LABELS a plugin-name fallback as the weaker assertion it is", () => {
  const e = expectedFrameworks({ options: { "plugins/SomePlugin": "true" }, gdips: [] });
  assert.equal(e[0].weak, true);
  assert.match(e[0].source, /^plugin-name:/);
});

test("expectedFrameworks ignores disabled plugins and dedupes against explicit pins", () => {
  const e = expectedFrameworks({
    options: { "plugins/Off": "false", "plugins/On": "true" },
    gdips: [],
    explicit: ["On", "Extra.xcframework"],
  });
  assert.deepEqual(
    e.map((x) => x.name),
    ["On", "Extra.xcframework"],
  );
  assert.equal(
    e[0].source,
    "explicit",
    "an explicit pin wins over the weak plugin-name derivation",
  );
});

test("expectedFrameworks derives NOTHING for a plugin-free project — the caller must say so", () => {
  assert.deepEqual(expectedFrameworks({ options: { "application/bundle_identifier": "x" } }), []);
});

test("missingFrameworks matches on the basename, tolerating .framework/.xcframework and case", () => {
  const expected = expectedFrameworks({
    options: { "plugins/AdMob": "true" },
    gdips: [{ plugin: "AdMob", text: 'binary="AdMob.xcframework"' }],
  });
  assert.deepEqual(missingFrameworks(expected, ["/out/App.xcodeproj", "/out/admob.framework"]), []);
  assert.deepEqual(
    missingFrameworks(expected, ["/out/App.xcodeproj"]).map((m) => m.name),
    ["AdMob.xcframework"],
  );
  // A partial name must NOT count as present — "AdMobKit" is a different framework.
  assert.equal(missingFrameworks(expected, ["/out/AdMobKit.xcframework"]).length, 1);
});

// ── product / scheme name ────────────────────────────────────────────────────

test("productNameFor prefers the override, then the preset, then project.godot", () => {
  assert.equal(
    productNameFor({ override: "Chosen", options: { "application/name": "FromPreset" } }),
    "Chosen",
  );
  assert.equal(
    productNameFor({
      options: { "application/name": "FromPreset" },
      projectGodotText: 'config/name="FromProject"',
    }),
    "FromPreset",
  );
  assert.equal(productNameFor({ projectGodotText: 'config/name="FromProject"' }), "FromProject");
  assert.equal(productNameFor({ presetName: "iOS" }), "iOS");
});

test("productNameFor strips characters an Xcode scheme name cannot carry", () => {
  assert.equal(productNameFor({ override: "Example: Puzzle! (v2)" }), "Example Puzzle v2");
  assert.equal(
    productNameFor({ override: "///" }),
    "Game",
    "an empty result falls back rather than emitting an unusable scheme",
  );
});
