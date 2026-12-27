// @policy-exempt: unit test of engine-version setup; it reads one command doc and writes only its own temp fixture projects
// Re-review F2/F3: /setup-game over a game whose detection has no concrete version ("phaser",
// "three", "4.x") must adopt without one, and /select-engine refuses a below-floor stored version
// BEFORE it writes anything.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { switchEngine } from "./engine-switch.mjs";
import { noVersionLine } from "./lib/engine-version.mjs";
import { engineFreeEnv, makeTempDir } from "./lib/test-tmp.mjs";
import { adoptBrownfield, initState, stampGate } from "./scope-state.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");

test("adopting a web game without --version never inherits Godot's intake seed", () => {
  const s = adoptBrownfield(
    initState({ mode: "import" }, () => "t"),
    { engine: "web", gameDirMode: "repo-root" },
    () => "t",
  );
  assert.equal(s.engine.engine, "web");
  assert.equal(s.engine.engineVersion, null);
});

test("adopt-brownfield --version phaser: refused, and the message says to omit --version", () => {
  const root = makeTempDir("adopt-phaser-");
  fs.mkdirSync(path.join(root, ".playdreams/var/state"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".playdreams/config.json"),
    JSON.stringify({ engine: "web", gameDir: ".", gameDirMode: "repo-root" }),
  );
  const r = spawnSync(
    process.execPath,
    [
      path.join(HERE, "scope-state.mjs"),
      "adopt-brownfield",
      "--engine",
      "web",
      "--version",
      "phaser",
    ],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /omit --version/);
  assert.doesNotMatch(r.stderr, /phaser-4/);
  assert.equal(fs.existsSync(path.join(root, ".playdreams/var/state/scope-state.json")), false);
});

test("/setup-game step 6 tells the agent to omit --version when detection has none", () => {
  const doc = fs.readFileSync(path.join(REPO, ".claude/commands/setup-game.md"), "utf8");
  const step = doc.split("\n").find((l) => l.includes("adopt-brownfield --engine"));
  assert.ok(step, "step 6 names adopt-brownfield");
  assert.match(doc, /omit `--version`/i);
});

test("select-engine: a below-floor stored godot version refuses BEFORE any write", async () => {
  const root = makeTempDir("switch-floor-");
  fs.mkdirSync(path.join(root, ".playdreams"), { recursive: true });
  fs.writeFileSync(path.join(root, ".playdreams/template-manifest.json"), "{}\n");
  const cfg = `${JSON.stringify({ engine: "web", engineVersions: { web: "phaser-4", godot: "4.5" } })}\n`;
  fs.writeFileSync(path.join(root, ".playdreams/config.json"), cfg);
  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\n");
  let gitCalled = false;
  const r = await switchEngine({
    root,
    engine: "godot",
    sourceFlag: path.join(root, "no-such-source"),
    noTools: true,
    gitRunner: () => {
      gitCalled = true;
      return "";
    },
  });
  assert.equal(r.ok, false);
  assert.match(r.lines.join("\n"), /4\.5.*below the godot minimum 4\.6/);
  assert.match(r.lines.join("\n"), /--engine-version/);
  assert.equal(gitCalled, false, "refused before the clean-tree check and the install");
  assert.equal(fs.readFileSync(path.join(root, ".playdreams/config.json"), "utf8"), cfg);
});

// R5: a DETECTED below-floor version (no stored, no explicit) refuses before the clean-tree check and
// before any file changes, dry run included.
for (const dryRun of [false, true])
  test(`select-engine: a detected godot 4.5 refuses BEFORE any write (dryRun ${dryRun})`, async () => {
    const root = makeTempDir("switch-detected-floor-");
    fs.mkdirSync(path.join(root, ".playdreams"), { recursive: true });
    fs.writeFileSync(path.join(root, ".playdreams/template-manifest.json"), "{}\n");
    const cfg = `${JSON.stringify({ engine: "web", engineVersions: { web: "phaser-4" } })}\n`;
    fs.writeFileSync(path.join(root, ".playdreams/config.json"), cfg);
    fs.writeFileSync(
      path.join(root, "project.godot"),
      'config_version=5\n[application]\nconfig/features=PackedStringArray("4.5")\n',
    );
    let gitCalled = false;
    const r = await switchEngine({
      root,
      engine: "godot",
      dryRun,
      sourceFlag: path.join(root, "no-such-source"),
      noTools: true,
      probe: { env: {}, onPath: () => null },
      gitRunner: () => {
        gitCalled = true;
        return "";
      },
    });
    assert.equal(r.ok, false, r.lines.join("\n"));
    assert.match(
      r.lines.join("\n"),
      /"4\.5" is below the godot minimum 4\.6.*detected from project\.godot/,
    );
    assert.equal(gitCalled, false, "refused before the clean-tree check and the install");
    assert.equal(fs.readFileSync(path.join(root, ".playdreams/config.json"), "utf8"), cfg);
  });

// The engine gate records what is installed, else null: never a guessed version.
function gateReadyDir(prefix) {
  const dir = makeTempDir(prefix);
  const state = path.join(dir, ".playdreams", "var", "state", "scope-state.json");
  fs.mkdirSync(path.dirname(state), { recursive: true });
  let g = stampGate(
    initState({}, () => "t"),
    "A_artDirection",
    () => "t",
  );
  g = stampGate(g, "B_gdd", () => "t");
  fs.writeFileSync(state, JSON.stringify(g));
  return { dir, state };
}
const resolveEngine = (dir, extra) =>
  spawnSync(
    process.execPath,
    [path.join(HERE, "scope-state-cli.mjs"), "resolve-engine", "--engine", "godot", ...extra],
    {
      cwd: dir,
      encoding: "utf8",
      windowsHide: true,
      // Never the developer's Godot: PATH is an empty dir and GODOT_BIN / GODOT_EDITOR_PATH unset.
      env: engineFreeEnv(makeTempDir("ss-gate-path-")),
    },
  );

const ledgerEngine = (state) => {
  const { engineGate, engine, engineVersion } = JSON.parse(fs.readFileSync(state, "utf8")).engine;
  return { engineGate, engine, engineVersion };
};
const writeConfig = (dir, cfg) =>
  fs.writeFileSync(path.join(dir, ".playdreams", "config.json"), `${JSON.stringify(cfg)}\n`);
const readConfig = (dir) =>
  JSON.parse(fs.readFileSync(path.join(dir, ".playdreams", "config.json"), "utf8"));

test("resolve-engine --engine godot with no --version and no Godot records null and says so", () => {
  const { dir, state } = gateReadyDir("ss-gate-none-");
  const before = ledgerEngine(state);
  assert.notEqual(
    before.engineGate,
    "resolved",
    "the seed is pending, so the test can see a change",
  );
  const r = resolveEngine(dir, []);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("[scope] engine resolved: godot (version unset)"), r.stdout);
  assert.ok(r.stdout.includes(noVersionLine("godot")), r.stdout);
  assert.deepEqual(ledgerEngine(state), {
    engineGate: "resolved",
    engine: "godot",
    engineVersion: null,
  });
});

test("resolve-engine: a stored config version wins over nothing detected; ledger and config agree", () => {
  const { dir, state } = gateReadyDir("ss-gate-stored-");
  writeConfig(dir, { engine: "godot", engineVersions: { godot: "4.7" } });
  const r = resolveEngine(dir, []);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes("[scope] engine resolved: godot 4.7"), r.stdout);
  assert.ok(!r.stdout.includes(noVersionLine("godot")), r.stdout);
  assert.deepEqual(ledgerEngine(state), {
    engineGate: "resolved",
    engine: "godot",
    engineVersion: "4.7",
  });
  assert.equal(readConfig(dir).engineVersions.godot, "4.7");
});

test("resolve-engine --version 4.8 over a stored 4.7: the ledger AND config record 4.8", () => {
  const { dir, state } = gateReadyDir("ss-gate-explicit-");
  writeConfig(dir, { engine: "godot", engineVersions: { godot: "4.7" } });
  const r = resolveEngine(dir, ["--version", "4.8"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(ledgerEngine(state), {
    engineGate: "resolved",
    engine: "godot",
    engineVersion: "4.8",
  });
  assert.deepEqual(readConfig(dir), { engine: "godot", engineVersions: { godot: "4.8" } });
});

test("resolve-engine --engine unreal: refused, nothing stamped", () => {
  const { dir, state } = gateReadyDir("ss-gate-unknown-");
  const before = fs.readFileSync(state, "utf8");
  const r = spawnSync(
    process.execPath,
    [path.join(HERE, "scope-state-cli.mjs"), "resolve-engine", "--engine", "unreal"],
    {
      cwd: dir,
      encoding: "utf8",
      windowsHide: true,
      env: engineFreeEnv(makeTempDir("ss-gate-path-")),
    },
  );
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /unknown engine "unreal"/);
  assert.equal(fs.readFileSync(state, "utf8"), before);
});

test("resolve-engine --engine godot --version 4.8 records 4.8 and prints no neutral line", () => {
  const { dir, state } = gateReadyDir("ss-gate-48-");
  // An installed project has a config.json; the gate refuses to record a version without one (R4).
  writeConfig(dir, { engine: "godot", engineVersions: {} });
  const r = resolveEngine(dir, ["--version", "4.8"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes(noVersionLine("godot")), r.stdout);
  assert.equal(JSON.parse(fs.readFileSync(state, "utf8")).engine.engineVersion, "4.8");
});

test("resolve-engine: a new game's starter project.godot takes the version, an existing game's never", () => {
  const godot = (scene, v) =>
    `run/main_scene="${scene}"\nconfig/features=PackedStringArray("${v}")\n`;
  const after = (scene) => {
    const { dir } = gateReadyDir("ss-gate-new-");
    writeConfig(dir, { engine: "godot", engineVersions: {} });
    fs.writeFileSync(path.join(dir, "project.godot"), godot(scene, "4.7"));
    assert.equal(resolveEngine(dir, ["--version", "4.8"]).status, 0);
    return fs.readFileSync(path.join(dir, "project.godot"), "utf8");
  };
  assert.equal(after(""), godot("", "4.8"));
  assert.equal(after("res://m.tscn"), godot("res://m.tscn", "4.7"));
});

// R7 (Sol review 2026-12-20): /select-engine asks the version for EVERY engine (web too, before the
// web branch stops), every "latest release" pointer is unnumbered, and the missing-version notice
// is relayed once.
test("/select-engine: the version confirmation runs before the web branch stops", () => {
  const doc = fs.readFileSync(path.join(REPO, ".claude/commands/select-engine.md"), "utf8");
  const ask = doc.indexOf("engine-version.mjs --engine <engine>");
  const web = doc.indexOf("**If `web`");
  assert.ok(ask !== -1 && web !== -1, "both steps are present");
  assert.ok(ask < web, "the version step comes first");
});

test("/select-engine: latest-release pointers name no version number; one notice is relayed", () => {
  const doc = fs.readFileSync(path.join(REPO, ".claude/commands/select-engine.md"), "utf8");
  const pointers = doc.slice(
    doc.indexOf("Pointers:"),
    doc.indexOf("Never propose a version number"),
  );
  assert.ok(pointers.length > 0, "the pointer list is present");
  assert.doesNotMatch(pointers, /Unity \d|Godot \d|Phaser \d|@\d/);
  assert.match(pointers, /the latest Unity release through Unity Hub/);
  assert.match(doc, /relay it once/i);
  assert.doesNotMatch(doc, /prints the neutral line — relay it\)/);
});

test("/upgrade-engine with no target names no example version", async () => {
  const { runUpgrade } = await import("./upgrade-engine.mjs");
  const r = runUpgrade({ root: makeTempDir("upg-none-"), active: () => null });
  assert.equal(r.ok, false);
  assert.match(r.message, /could not resolve a target version/);
  assert.doesNotMatch(r.message, /\d+\.\d+/);
});

// R4 (Sol re-check 2026-12-20): config is staged before the ledger. A config that cannot take the
// version refuses the gate; the ledger stays pending and config untouched (never a resolved ledger
// disagreeing with config).
test("resolve-engine --version 4.8 with no config.json: refused, ledger still pending", () => {
  const { dir, state } = gateReadyDir("ss-gate-nocfg-");
  const before = fs.readFileSync(state, "utf8");
  const r = resolveEngine(dir, ["--version", "4.8"]);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /cannot record godot 4\.8 in \.playdreams\/config\.json/);
  assert.equal(fs.readFileSync(state, "utf8"), before);
});

test("resolve-engine --version 4.8 over an unreadable config.json: refused, both untouched", () => {
  const { dir, state } = gateReadyDir("ss-gate-badcfg-");
  const cfgPath = path.join(dir, ".playdreams", "config.json");
  fs.writeFileSync(cfgPath, "{ not json");
  const before = fs.readFileSync(state, "utf8");
  const r = resolveEngine(dir, ["--version", "4.8"]);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /unreadable/);
  assert.equal(fs.readFileSync(state, "utf8"), before);
  assert.equal(fs.readFileSync(cfgPath, "utf8"), "{ not json");
});
