import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join as pjoin } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  checkInstall,
  DEST_REL,
  globToRegExp,
  install,
  matchRule,
  RULES_PATH,
  resolveRules,
  TEMPLATE_DIR,
  validateRules,
} from "./unity-art-import.mjs";

const canonical = JSON.parse(readFileSync(RULES_PATH, "utf8"));

test("globs: ** any depth, * one segment, case-insensitive", () => {
  assert.ok(globToRegExp("Assets/Art/**").test("assets/art/hero/idle.png"));
  assert.ok(globToRegExp("Assets/*/x.png").test("Assets/UI/x.png"));
  assert.ok(!globToRegExp("Assets/*/x.png").test("Assets/UI/deep/x.png"));
});

test("first matching rule wins; unmatched paths get no rule", () => {
  assert.equal(matchRule(canonical.rules, "Assets/Art/Anim/boss_death.png").spriteMode, "Multiple");
  assert.equal(matchRule(canonical.rules, "Assets/Art/hero.png").spriteMode, "Single");
  assert.equal(matchRule(canonical.rules, "Assets/Plugins/logo.png"), null);
});

test("resolution fills PPU on sprite rules and applies pixel art", () => {
  const r = resolveRules(canonical, { pixelsPerUnit: 16, pixelArt: true });
  const sprite = matchRule(r.rules, "Assets/Art/hero.png");
  assert.equal(sprite.pixelsPerUnit, 16);
  assert.equal(sprite.filter, "Point");
  assert.equal(sprite.compression, "Uncompressed");
  assert.equal(matchRule(r.rules, "Assets/Art/Textures/rock.png").pixelsPerUnit, undefined);
  assert.equal(canonical.rules[5].filter, "Bilinear", "the canonical file is not mutated");
});

test("the canonical rules validate; bad values are named", () => {
  assert.deepEqual(validateRules(canonical), []);
  const bad = { rulesVersion: 1, rules: [{ match: "", filter: "Blurry", maxSize: 3000 }] };
  const errs = validateRules(bad).join("\n");
  for (const s of ["match", "filter", "maxSize"]) assert.match(errs, new RegExp(s));
});

test("the C# template guards first import, stamps a version, and matches the rules version", () => {
  const cs = readFileSync(pjoin(TEMPLATE_DIR, "PlayDreamsArtImport.cs"), "utf8");
  assert.match(cs, /importSettingsMissing/);
  assert.match(cs, /playdreams-import-rules:v/);
  assert.match(cs, new RegExp(`SupportedRulesVersion = ${canonical.rulesVersion};`));
  assert.match(cs, /MenuItem\("PlayDreams\/Art Import\/Reapply Rules"\)/);
  const asmdef = JSON.parse(
    readFileSync(pjoin(TEMPLATE_DIR, "PlayDreams.ArtImport.Editor.asmdef"), "utf8"),
  );
  assert.deepEqual(asmdef.includePlatforms, ["Editor"]);
});

function unityProject({ artStyle = "stylized", ppu = 32 } = {}) {
  const root = makeTempDir("unity-art-");
  mkdirSync(pjoin(root, "Game", "Assets"), { recursive: true });
  mkdirSync(pjoin(root, "Game", "ProjectSettings"), { recursive: true });
  writeFileSync(
    pjoin(root, "Game", "ProjectSettings", "ProjectVersion.txt"),
    "m_EditorVersion: 6000.4.6f1\n",
  );
  mkdirSync(pjoin(root, ".playdreams", "var", "jen"), { recursive: true });
  writeFileSync(pjoin(root, ".playdreams", "config.json"), JSON.stringify({ gameDir: "Game" }));
  writeFileSync(
    pjoin(root, ".playdreams", "var", "jen", "art-direction.json"),
    JSON.stringify({ artStyle, resolution: { pixelsPerUnit: ppu } }),
  );
  return root;
}

test("install writes the importer, asmdef and resolved rules from art direction", () => {
  const root = unityProject({ artStyle: "pixel", ppu: 16 });
  try {
    const { v } = install({ root });
    assert.equal(v.status, "pass");
    const rules = JSON.parse(
      readFileSync(pjoin(root, "Game", DEST_REL, "playdreams-import-rules.json"), "utf8"),
    );
    assert.equal(rules.rules.find((r) => r.match === "Assets/Art/**").pixelsPerUnit, 16);
    assert.equal(rules.rules.find((r) => r.match === "Assets/Art/**").filter, "Point");
    assert.ok(existsSync(pjoin(root, "Game", DEST_REL, "PlayDreamsArtImport.cs")));
    assert.equal(checkInstall({ unityDir: pjoin(root, "Game") }).status, "pass");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reinstall preserves a project-edited rules file unless forced", () => {
  const root = unityProject();
  try {
    install({ root });
    const rulesPath = pjoin(root, "Game", DEST_REL, "playdreams-import-rules.json");
    writeFileSync(
      rulesPath,
      readFileSync(rulesPath, "utf8").replace('"maxSize": 4096', '"maxSize": 1024'),
    );
    const again = install({ root });
    assert.deepEqual(again.preserved, [rulesPath]);
    assert.match(readFileSync(rulesPath, "utf8"), /"maxSize": 1024/);
    install({ root, force: true });
    assert.doesNotMatch(readFileSync(rulesPath, "utf8"), /"maxSize": 1024/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("not a Unity project, or not installed, is absent; a stale version fails", () => {
  const root = unityProject();
  try {
    assert.equal(checkInstall({ unityDir: pjoin(root, "Game") }).status, "absent");
    assert.equal(install({ root, unityDir: pjoin(root, "nope") }).v.status, "absent");
    install({ root });
    const manifest = pjoin(
      root,
      "Game",
      "Assets",
      "PlayDreams",
      "ArtImport",
      ".art-import-install.json",
    );
    const m = JSON.parse(readFileSync(manifest, "utf8"));
    writeFileSync(manifest, JSON.stringify({ ...m, rulesVersion: 0 }));
    assert.equal(checkInstall({ unityDir: pjoin(root, "Game") }).status, "fail");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dry-run writes nothing", () => {
  const root = unityProject();
  try {
    const { written } = install({ root, dryRun: true });
    assert.ok(written.length >= 3);
    assert.equal(existsSync(pjoin(root, "Game", DEST_REL)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
