import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  activeEngineVersion,
  classifyVersion,
  compareEngineVersions,
  defaultVersionFor,
  ENGINE_VERSIONS,
  EngineVersionError,
  FLOOR,
  isNewMajor,
  isProjectVerified,
  normalizeUnityEditorVersion,
  readVerified,
  recordVerified,
  setEngineVersion,
  storedOrDefault,
  TESTED,
  untestedNote,
  validVersionsFor,
} from "./engine-version.mjs";
import { migrateConfigText, migrateEngineVersionConfig } from "./engine-version-migrate.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("valid versions per engine; no default version for any engine", () => {
  assert.deepEqual(validVersionsFor("godot"), ["4.6", "4.7", "4.8"]);
  assert.deepEqual(validVersionsFor("unity"), ["6"]);
  assert.deepEqual(validVersionsFor("web"), ["phaser-4"]);
  assert.deepEqual(validVersionsFor("unreal"), []);
  assert.equal(defaultVersionFor("godot"), null);
  assert.equal(defaultVersionFor("unity"), null);
  assert.equal(defaultVersionFor("web"), null);
  assert.equal(defaultVersionFor("unreal"), null);
});

test("godot's valid set includes the project's supported validator versions", () => {
  const root = makeTempDir("ev-");
  try {
    const p = join(root, ".playdreams/mcp-servers/godot-game-engineering/resources");
    mkdirSync(p, { recursive: true });
    writeFileSync(join(p, "validation-rules.json"), JSON.stringify({ godot_version: "4.6, 4.9" }));
    assert.deepEqual(validVersionsFor("godot", { root }), ["4.6", "4.7", "4.8", "4.9"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("activeEngineVersion: the engine's entry, else a valid legacy value, else null", () => {
  assert.equal(
    activeEngineVersion({ engine: "web", engineVersions: { web: "phaser-4" } }),
    "phaser-4",
  );
  assert.equal(activeEngineVersion({ engine: "godot", engineVersions: { web: "phaser-4" } }), null);
  assert.equal(activeEngineVersion({ engine: "godot", engineVersion: "4.6" }), "4.6");
  assert.equal(activeEngineVersion({ engine: "web", engineVersion: "4.7" }), null);
  assert.equal(activeEngineVersion({ engine: "unity", engineVersion: "4.7" }), null);
  assert.equal(activeEngineVersion({}), null);
  assert.equal(activeEngineVersion(null), null);
});

test("setEngineVersion writes only its engine, keeps key order and folds the legacy value", () => {
  const cfg = { mode: "cli", engine: "godot", engineVersion: "4.6", models: {} };
  const next = setEngineVersion(cfg, "web", "phaser-4");
  assert.deepEqual(Object.keys(next), ["mode", "engine", "engineVersions", "models"]);
  assert.deepEqual(next.engineVersions, { godot: "4.6", web: "phaser-4" });
  assert.equal(cfg.engineVersion, "4.6", "input untouched");
  const again = setEngineVersion(
    { engine: "web", engineVersions: { godot: "4.6" } },
    "web",
    "phaser-4",
  );
  assert.deepEqual(again.engineVersions, { godot: "4.6", web: "phaser-4" });
});

test("setEngineVersion refuses a version that is not the engine's", () => {
  assert.throws(
    () => setEngineVersion({ engine: "web" }, "web", "4.7"),
    (e) =>
      e instanceof EngineVersionError && /"4\.7" is not a web version.*phaser-4/.test(e.message),
  );
  assert.throws(() => setEngineVersion({}, "unreal", "5"), /unknown engine "unreal"/);
});

test("storedOrDefault (alias of storedVersionFor): own valid entry, same-engine legacy value, else null", () => {
  assert.equal(storedOrDefault({ engineVersions: { godot: "4.6" } }, "godot"), "4.6");
  assert.equal(storedOrDefault({ engine: "godot", engineVersion: "4.6" }, "godot"), "4.6");
  assert.equal(storedOrDefault({ engine: "godot", engineVersion: "4.6" }, "web"), null);
  assert.equal(storedOrDefault({ engineVersions: { web: "4.7" } }, "web"), null);
});

test("migration: a valid legacy value moves under its engine, byte-preserving", () => {
  const text =
    '{\n  "mode": "cli",\n  "engine": "godot",\n  "engineVersion": "4.6",\n  "x": [1, 2]\n}\n';
  const r = migrateConfigText(text);
  assert.equal(r.changed, true);
  assert.equal(
    r.text,
    '{\n  "mode": "cli",\n  "engine": "godot",\n  "engineVersions": { "godot": "4.6" },\n  "x": [1, 2]\n}\n',
  );
  assert.deepEqual(migrateConfigText(r.text), {
    text: r.text,
    changed: false,
    skipped: "no-legacy-key",
  });
});

test("migration: an invalid legacy value is dropped, no default (web + 4.7)", () => {
  const text = '{\r\n    "engine": "web",\r\n    "engineVersion": "4.7"\r\n}\r\n';
  const r = migrateConfigText(text);
  assert.equal(r.text, '{\r\n    "engine": "web",\r\n    "engineVersions": {}\r\n}\r\n');
});

test("migration: a legacy forward version (4.8) survives under its engine", () => {
  const r = migrateConfigText('{\n  "engine": "godot",\n  "engineVersion": "4.8"\n}\n');
  assert.deepEqual(JSON.parse(r.text).engineVersions, { godot: "4.8" });
});

test("migration: legacy beside engineVersions is dropped, the entry kept, re-serialized in its indent", () => {
  const text =
    '{\n\t"engine": "unity",\n\t"engineVersion": "6",\n\t"engineVersions": { "web": "phaser-4" }\n}\n';
  const r = migrateConfigText(text);
  assert.deepEqual(JSON.parse(r.text), {
    engine: "unity",
    engineVersions: { web: "phaser-4", unity: "6" },
  });
  assert.match(r.text, /^\{\n\t"engine"/);
});

test("migration: no engine, unparseable or no legacy key -> untouched", () => {
  for (const text of ['{ "engineVersion": "4.7" }\n', "{ nope", '{ "engine": "godot" }\n'])
    assert.equal(migrateConfigText(text).changed, false);
});

test("migrateEngineVersionConfig rewrites the file once and is a no-op on the second run", () => {
  const root = makeTempDir("ev-");
  try {
    mkdirSync(join(root, ".playdreams"));
    const p = join(root, ".playdreams/config.json");
    writeFileSync(p, '{\n  "engine": "web",\n  "engineVersion": "4.7"\n}\n');
    assert.equal(migrateEngineVersionConfig(root).changed, true);
    const once = readFileSync(p, "utf8");
    assert.equal(migrateEngineVersionConfig(root).changed, false);
    assert.equal(readFileSync(p, "utf8"), once);
    assert.equal(migrateEngineVersionConfig(join(root, "missing")).changed, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── Forward versions: a minimum per engine, never a maximum (owner's rule) ──

test("FLOOR and TESTED per engine; the old ENGINE_VERSIONS name is the TESTED list", () => {
  assert.deepEqual(FLOOR, { godot: "4.6", unity: "6", web: "phaser-4" });
  assert.deepEqual(TESTED, { godot: ["4.6", "4.7", "4.8"], unity: ["6"], web: ["phaser-4"] });
  assert.equal(ENGINE_VERSIONS, TESTED);
});

test("classifyVersion: tested, untested-forward (a new major included), below-floor, invalid", () => {
  const table = [
    ["godot", "4.6", "tested"],
    ["godot", "4.7", "tested"],
    ["godot", "4.8", "tested"],
    ["godot", "4.9", "untested-forward"],
    ["godot", "4.10", "untested-forward"],
    ["godot", "5.0", "untested-forward"],
    ["godot", "4.5", "below-floor"],
    ["godot", "3.6", "below-floor"],
    ["godot", "phaser-4", "invalid"],
    ["godot", "4.7.2", "tested"], // a patch release compares by major.minor (review H2)
    ["godot", "banana", "invalid"],
    ["unity", "6", "tested"],
    ["unity", "7", "untested-forward"],
    ["unity", "7000.0.1f1", "untested-forward"],
    ["unity", "6000.7.1f1", "tested"],
    ["unity", "2022.3.10f1", "below-floor"],
    ["unity", "2022", "below-floor"],
    ["unity", "legacy-2021", "below-floor"],
    ["unity", "5", "below-floor"],
    ["unity", "4.7", "invalid"],
    ["web", "phaser-4", "tested"],
    ["web", "phaser-5", "untested-forward"],
    ["web", "phaser-3", "below-floor"],
    ["web", "4.7", "invalid"],
    ["unreal", "5", "invalid"],
  ];
  for (const [engine, v, want] of table)
    assert.equal(classifyVersion(engine, v), want, `${engine} ${v}`);
});

test("comparison is numeric, never textual: 4.10 > 4.9, phaser-10 > phaser-9", () => {
  assert.equal(compareEngineVersions("godot", "4.10", "4.9"), 1);
  assert.equal(compareEngineVersions("godot", "4.9", "4.10"), -1);
  assert.equal(compareEngineVersions("web", "phaser-10", "phaser-9"), 1);
  assert.equal(compareEngineVersions("unity", "7", "6"), 1);
  assert.equal(compareEngineVersions("godot", "4.7", "nope"), null);
});

test("Unity editor versions normalise to the major; year versions are legacy", () => {
  assert.deepEqual(normalizeUnityEditorVersion("6000.7.1f1"), {
    key: "6",
    minor: "6.7",
    editorVersion: "6000.7.1f1",
  });
  assert.equal(normalizeUnityEditorVersion("7000.0.1f1")?.key, "7");
  assert.equal(normalizeUnityEditorVersion("2022.3.10f1")?.key, "legacy-2022");
  assert.equal(normalizeUnityEditorVersion("6000"), null);
});

test("forward versions are accepted by every writer path: 4.8 and 5.0 set, a stored 4.8 survives", () => {
  assert.deepEqual(setEngineVersion({}, "godot", "4.8").engineVersions, { godot: "4.8" });
  assert.deepEqual(setEngineVersion({}, "godot", "5.0").engineVersions, { godot: "5.0" });
  assert.deepEqual(setEngineVersion({}, "unity", "7").engineVersions, { unity: "7" });
  assert.equal(storedOrDefault({ engineVersions: { godot: "4.8" } }, "godot"), "4.8");
  assert.equal(storedOrDefault({ engine: "godot", engineVersion: "5.0" }, "godot"), "5.0");
  assert.equal(activeEngineVersion({ engine: "godot", engineVersion: "4.8" }), "4.8");
});

test("below the floor is the only semantic refusal, and its message names the floor", () => {
  assert.throws(
    () => setEngineVersion({}, "godot", "4.5"),
    (e) =>
      e instanceof EngineVersionError && /"4\.5" is below the godot minimum 4\.6/.test(e.message),
  );
  assert.throws(
    () => setEngineVersion({}, "godot", "phaser-4"),
    /"phaser-4" is not a godot version — godot versions look like 4\.7 \(minimum 4\.6\)/,
  );
  // A stored below-floor value is refused, never swapped for the default: see the review L1 test.
});

test("untestedNote: empty when tested, names the tested set, flags a new major", () => {
  assert.equal(untestedNote("godot", "4.7"), "");
  assert.match(
    untestedNote("godot", "4.9"),
    /^Godot 4\.9 is newer than the harness has tested \(tested: 4\.6, 4\.7, 4\.8\) — accepted; \/upgrade-engine 4\.9 verifies it$/,
  );
  assert.match(untestedNote("godot", "5.0"), /new major version: expect breaking API changes/);
  assert.match(untestedNote("unity", "7"), /^Unity 7 is newer.*new major version/);
  assert.equal(isNewMajor("godot", "4.8"), false);
  assert.equal(isNewMajor("web", "phaser-5"), true);
});

test("engine-verified record: written per project, read back, refused below the floor", () => {
  const root = makeTempDir("ev-verified-");
  try {
    assert.equal(isProjectVerified(root, "godot", "4.8"), false);
    recordVerified(root, "godot", "4.8", ["import", "smoke", "gut"], { now: () => "T" });
    assert.deepEqual(readVerified(root), {
      godot: { 4.8: { at: "T", checks: ["import", "smoke", "gut"] } },
    });
    assert.equal(isProjectVerified(root, "godot", "4.8"), true);
    assert.equal(isProjectVerified(root, "godot", "4.9"), false);
    assert.throws(() => recordVerified(root, "godot", "4.5", ["import"]), EngineVersionError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the FLOOR agrees with the tool-compat minimums (godot, unity-editor, phaser)", () => {
  const compat = JSON.parse(readFileSync(join(REPO, ".playdreams/tool-compat.json"), "utf8")).tools;
  assert.equal(compat.godot.min, FLOOR.godot);
  assert.equal(normalizeUnityEditorVersion(compat["unity-editor"].min)?.key, FLOOR.unity);
  assert.equal(`phaser-${compat.phaser.min.split(".")[0]}`, FLOOR.web);
});

// Review H2: the legacy version shapes classify below the floor (never "invalid", which a caller
// could let through); a Godot patch version compares by its major.minor.
test("legacy shapes are below the floor: Unity year + 5.x, Godot 3.x / 3 / a below-floor patch", () => {
  const table = [
    ["unity", "2022.3", "below-floor"],
    ["unity", "2021.3.5f1c1", "below-floor"],
    ["unity", "5.6.7f1", "below-floor"],
    ["unity", "2019", "below-floor"],
    ["unity", "6000.0.23f1c1", "tested"],
    ["godot", "3.x", "below-floor"],
    ["godot", "3", "below-floor"],
    ["godot", "4.5.1", "below-floor"],
    ["godot", "4.7.1", "tested"],
    ["godot", "4.8.2", "tested"],
    ["godot", "4.9.1", "untested-forward"],
    ["godot", "4.x", "invalid"],
    ["godot", "4", "invalid"],
  ];
  for (const [engine, v, want] of table)
    assert.equal(classifyVersion(engine, v), want, `${engine} ${v}`);
  assert.equal(compareEngineVersions("godot", "4.7.1", "4.7"), 0);
  assert.equal(normalizeUnityEditorVersion("2021.3.5f1c1")?.key, "legacy-2021");
});

// Review L1: a below-floor stored value is never silently swapped for the default.
test("a below-floor stored version is refused on write paths and warned on read paths", () => {
  assert.throws(
    () => storedOrDefault({ engineVersions: { godot: "4.5" } }, "godot"),
    (e) => e instanceof EngineVersionError && /"4\.5" is below the godot minimum/.test(e.message),
  );
  assert.throws(
    () => storedOrDefault({ engine: "godot", engineVersion: "4.5" }, "godot"),
    EngineVersionError,
  );
  const warned = [];
  const warn = (m) => warned.push(m);
  assert.equal(activeEngineVersion({ engine: "godot", engineVersion: "4.5" }, { warn }), "4.5");
  assert.equal(
    activeEngineVersion({ engine: "godot", engineVersions: { godot: "4.5" } }, { warn }),
    "4.5",
  );
  assert.equal(warned.length, 2);
  assert.match(warned[0], /below the godot minimum 4\.6/);
  const text = '{\n  "engine": "godot",\n  "engineVersion": "4.5"\n}\n';
  assert.deepEqual(migrateConfigText(text), { text, changed: false, skipped: "below-floor" });
});
