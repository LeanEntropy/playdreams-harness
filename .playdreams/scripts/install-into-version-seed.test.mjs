// @policy-exempt: installer CLI test, slow; the full suite runs it
// Re-review F1: a fresh install into an existing Godot game records the GAME's version (its
// project.godot config/features), never the harness default.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { noVersionLine } from "./lib/engine-version.mjs";
import {
  runInstall as installCli,
  preparedProject,
  smallSource,
} from "./lib/prepared-project-testkit.mjs";
import { fixedGitDir, makeTempDir } from "./lib/test-tmp.mjs";
import { initState, resolveEngineGate, stampGate } from "./scope-state.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
process.env.GIT_DIR = fixedGitDir(); // the installer asks for this checkout's commit
// The cases are decisions about the version, so a cut-down source will do. No Godot of this machine.
const runInstall = (target, ...flags) => installCli(smallSource(), target, ...flags);
const installed = () => preparedProject(smallSource(), "--engine", "godot");
const configOf = (target) =>
  JSON.parse(readFileSync(join(target, ".playdreams", "config.json"), "utf8"));

test("CLI: --engine godot into a 4.6 game seeds config at 4.6 (the game's own project.godot)", () => {
  const target = makeTempDir("cli-seed-46-");
  writeFileSync(
    join(target, "project.godot"),
    'config_version=5\n\n[application]\nconfig/name="Old"\nconfig/features=PackedStringArray("4.6", "GL Compatibility")\n',
  );
  runInstall(target, "--engine", "godot");
  const cfg = JSON.parse(readFileSync(join(target, ".playdreams", "config.json"), "utf8"));
  assert.equal(cfg.engineVersions.godot, "4.6");
});

test("CLI: --engine godot into an EMPTY dir with no Godot records no version and says so", () => {
  const { stdout, copy } = installed(); // this very install, once for all cases below
  const target = copy("cli-seed-none-");
  // The cut-down source is complete: nothing was held back, and the projection ran.
  assert.doesNotMatch(stdout, /HELD GROUP|run manually/);
  assert.match(stdout, /\.claude projected/);
  const cfg = JSON.parse(readFileSync(join(target, ".playdreams", "config.json"), "utf8"));
  assert.deepEqual(cfg.engineVersions, {});
  assert.ok(stdout.includes(noVersionLine("godot")), stdout);
});

// R8 (Sol review 2026-12-20): the version is resolved for the EFFECTIVE engine, --engine or not,
// from evidence read before the install writes anything.
test("CLI: a re-install WITHOUT --engine records the version the project now shows", () => {
  const target = installed().copy("cli-reinstall-");
  assert.deepEqual(configOf(target).engineVersions, {}, "nothing to detect on the first install");
  writeFileSync(
    join(target, "project.godot"),
    'config_version=5\n[application]\nconfig/features=PackedStringArray("4.6")\n',
  );
  runInstall(target);
  assert.equal(configOf(target).engine, "godot");
  assert.deepEqual(configOf(target).engineVersions, { godot: "4.6" });
});

test("CLI: a re-install WITHOUT --engine and nothing detected prints the neutral line once", () => {
  const target = installed().copy("cli-reinstall-none-");
  const out = runInstall(target);
  assert.equal(out.split(noVersionLine("godot")).length - 1, 1, out);
  assert.deepEqual(configOf(target).engineVersions, {});
});

// N1 (Sol re-check 2026-12-20): a re-install that FILLS config's unset version from detection also
// fills the matching resolved ledger record, so /game-status and config agree.
const ledgerPath = (target) => join(target, ".playdreams", "var", "state", "scope-state.json");
test("CLI: a re-install filling the version also fills the resolved ledger's null version", () => {
  const target = installed().copy("cli-reinstall-ledger-");
  let s = stampGate(
    initState({}, () => "t"),
    "A_artDirection",
    () => "t",
  );
  s = resolveEngineGate(
    stampGate(s, "B_gdd", () => "t"),
    "godot",
    null,
    () => "t",
  );
  mkdirSync(join(target, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(ledgerPath(target), JSON.stringify(s));
  writeFileSync(
    join(target, "project.godot"),
    'config_version=5\n[application]\nconfig/features=PackedStringArray("4.6")\n',
  );
  runInstall(target);
  assert.deepEqual(configOf(target).engineVersions, { godot: "4.6" });
  const led = JSON.parse(readFileSync(ledgerPath(target), "utf8")).engine;
  assert.equal(led.engineGate, "resolved");
  assert.equal(led.engine, "godot");
  assert.equal(led.engineVersion, "4.6", "the ledger agrees with config");
});

test("CLI: a re-install never rewrites a ledger resolved for ANOTHER engine or with a version", () => {
  const target = installed().copy("cli-reinstall-ledger-keep-");
  let s = stampGate(
    initState({}, () => "t"),
    "A_artDirection",
    () => "t",
  );
  s = resolveEngineGate(
    stampGate(s, "B_gdd", () => "t"),
    "web",
    null,
    () => "t",
  );
  mkdirSync(join(target, ".playdreams", "var", "state"), { recursive: true });
  const text = JSON.stringify(s);
  writeFileSync(ledgerPath(target), text);
  writeFileSync(
    join(target, "project.godot"),
    'config_version=5\n[application]\nconfig/features=PackedStringArray("4.6")\n',
  );
  runInstall(target);
  assert.equal(readFileSync(ledgerPath(target), "utf8"), text);
});
