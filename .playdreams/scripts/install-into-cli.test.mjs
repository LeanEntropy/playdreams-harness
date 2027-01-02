// @policy-exempt: installer unit tests, slow; the full suite runs them
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { eject } from "./eject.mjs";
import { resolveInstallEngine } from "./install-into.mjs";
import { noVersionLine } from "./lib/engine-version.mjs";
import { smallSource } from "./lib/prepared-project-testkit.mjs";
import { fixedGitDir, makeTempDir } from "./lib/test-tmp.mjs";

process.env.GIT_DIR = fixedGitDir(); // the installer asks for this checkout's commit
// --- An install is FOR the target's engine; the harness's own config.json never decides it. ---
const SRC = smallSource(
  ".playdreams/scripts/onboard.mjs",
  ".playdreams/scripts/lib/codex-families.mjs",
);
const INSTALL_CLI = join(SRC, ".playdreams", "scripts", "install-into.mjs");
const putJson = (root, rel, value) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), JSON.stringify(value));
};

test("resolveInstallEngine: an empty target is null even when the source config says godot", () => {
  const source = makeTempDir("engine-src-");
  const target = makeTempDir("engine-dst-");
  putJson(source, ".playdreams/config.json", { engine: "godot" });
  const fsLike = { readFileSync };
  assert.equal(resolveInstallEngine(fsLike, source, target), null);
  putJson(target, ".playdreams/config.json", { engine: "web" });
  assert.equal(resolveInstallEngine(fsLike, source, target), "web");
});

test("CLI: no --engine on a target that declares none exits 2 and writes nothing", () => {
  const target = makeTempDir("cli-no-engine-");
  let err = null;
  try {
    execFileSync(process.execPath, [INSTALL_CLI, target, "--no-tools"], {
      windowsHide: true,
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (e) {
    err = e;
  }
  assert.ok(err, "the CLI must fail");
  assert.equal(err.status, 2);
  assert.match(err.stderr, /declares no engine — pass --engine godot\|unity\|web/);
  assert.deepEqual(readdirSync(target), [], "nothing written");
});

const installedVersion = () =>
  JSON.parse(readFileSync(join(SRC, ".playdreams", "template-manifest.json"), "utf8"))
    .templateVersion;
const readMarker = (root) =>
  JSON.parse(readFileSync(join(root, ".playdreams", "harness-version.json"), "utf8"));

// A temp key file per run: --no-trial writes to the key file, never the developer's own. The env
// scrub: never the developer's Godot (a nonexistent GODOT_BIN), so no version is detected.
const keyEnv = () => {
  const keyDir = makeTempDir("cli-key-");
  return {
    ...process.env,
    PLAYDREAMS_MCP_TOKEN: "",
    PLAYDREAMS_MCP_TOKEN_FILE: join(keyDir, "pd-key.json"),
    GODOT_BIN: join(keyDir, "no-godot.exe"),
    GODOT_EDITOR_PATH: "",
  };
};
const TRIAL_LINE =
  "[install] PlayDreams services start on a free 7-day trial. Sign in any time with Google or GitHub: the Keys page or say 'sign me in'.";

test("CLI: a fresh --engine web install records harness-version.json", () => {
  const target = makeTempDir("cli-version-");
  const env = keyEnv();
  const stdout = execFileSync(
    process.execPath,
    [INSTALL_CLI, target, "--engine", "web", "--no-tools"],
    {
      windowsHide: true,
      encoding: "utf8",
      stdio: "pipe",
      input: "", // stdin closed at once: any prompt would read EOF, so none may exist
      env,
    },
  );
  assert.ok(stdout.includes(TRIAL_LINE), "the one trial line");
  assert.doesNotMatch(stdout, /GitHub username|Sign in to PlayDreams|REQUIRED: sign in/);
  assert.equal(existsSync(env.PLAYDREAMS_MCP_TOKEN_FILE), false, "no key file written");
  assert.match(stdout, /Installed\. What to do next:/);
  assert.match(stdout, /type: \$new-game/);
  assert.doesNotMatch(stdout, /run manually/, "the target's own projection ran");
  const marker = readMarker(target);
  assert.equal(marker.version, installedVersion());
  assert.ok(marker.commit === null || /^[0-9a-f]{40}$/.test(marker.commit), "HEAD sha or null");
  assert.equal(marker.previousVersion, null);
  assert.equal(marker.previousCommit, null);
  assert.ok(!Number.isNaN(Date.parse(marker.updatedAt)));
  assert.deepEqual(marker.preservedModules, []);
  const cfg = JSON.parse(readFileSync(join(target, ".playdreams", "config.json"), "utf8"));
  assert.deepEqual(cfg.engineVersions, {}, "no phaser installed: no version, never a default");
  assert.equal(cfg.engineVersion, undefined);
  assert.ok(stdout.includes(noVersionLine("web")), stdout);
});

test("CLI: a re-install overwrites harness-version.json and keeps the old one as previous*", () => {
  const target = makeTempDir("cli-version-reinstall-");
  putJson(target, ".playdreams/harness-version.json", { version: "1.0.0", commit: "abc123" });
  const env = keyEnv();
  // --no-sign-in is the old name of --no-trial: it still records the no-trial marker.
  const stdout = execFileSync(
    process.execPath,
    [INSTALL_CLI, target, "--engine", "web", "--no-tools", "--no-sign-in"],
    { windowsHide: true, encoding: "utf8", stdio: "pipe", input: "", env },
  );
  assert.equal(JSON.parse(readFileSync(env.PLAYDREAMS_MCP_TOKEN_FILE, "utf8")).no_trial, true);
  assert.match(stdout, /No trial \(--no-trial\)/);
  assert.ok(!stdout.includes(TRIAL_LINE));
  const marker = readMarker(target);
  assert.equal(marker.version, installedVersion());
  assert.equal(marker.previousVersion, "1.0.0");
  assert.equal(marker.previousCommit, "abc123");
});

test("CLI: a dry run writes no harness-version.json", () => {
  const target = makeTempDir("cli-version-dry-");
  execFileSync(
    process.execPath,
    [INSTALL_CLI, target, "--engine", "web", "--no-tools", "--dry-run"],
    { windowsHide: true, encoding: "utf8", stdio: "pipe" },
  );
  assert.equal(existsSync(join(target, ".playdreams", "harness-version.json")), false);
});

test("CLI: --no-trial writes no_trial: true to the key file", () => {
  const target = makeTempDir("cli-no-trial-");
  const env = keyEnv();
  const stdout = execFileSync(
    process.execPath,
    [INSTALL_CLI, target, "--engine", "web", "--no-tools", "--no-trial"],
    { windowsHide: true, encoding: "utf8", stdio: "pipe", input: "", env },
  );
  assert.deepEqual(JSON.parse(readFileSync(env.PLAYDREAMS_MCP_TOKEN_FILE, "utf8")), {
    no_trial: true,
  });
  assert.match(stdout, /No trial \(--no-trial\)/);
});

// --- .gdignore only where THIS install created a harness-only folder in a repo-root Godot game ---
const ONBOARD_CLI = join(SRC, ".playdreams", "scripts", "onboard.mjs");
const GODOT_PROJECT = 'config_version=5\nconfig/features=PackedStringArray("4.7")\n';
const onboard = (target) =>
  execFileSync(process.execPath, [ONBOARD_CLI, target, "--no-tools", "--no-trial"], {
    windowsHide: true,
    encoding: "utf8",
    stdio: "pipe",
    input: "",
    env: keyEnv(),
  });

test("onboard: a repo-root Godot game gets no docs/; the report lands in the state dir", () => {
  const target = makeTempDir("onboard-gdignore-");
  writeFileSync(join(target, "project.godot"), GODOT_PROJECT);
  onboard(target);
  const md = join(target, ".playdreams", "var", "state", "onboarding-report.md");
  assert.ok(existsSync(md), "the Markdown report sits beside its JSON twin");
  assert.equal(
    existsSync(join(target, "docs")),
    false,
    "onboarding creates nothing in res://docs/",
  );
  assert.ok(existsSync(join(target, "_bmad", ".gdignore")), "_bmad/ ships its own .gdignore");
});

test("onboard: a PRE-EXISTING docs/ (the game's own, e.g. docs/tutorial.png) gets NO .gdignore", () => {
  const target = makeTempDir("onboard-gdignore-own-");
  writeFileSync(join(target, "project.godot"), GODOT_PROJECT);
  mkdirSync(join(target, "docs"));
  writeFileSync(join(target, "docs", "tutorial.png"), "png");
  onboard(target);
  assert.equal(existsSync(join(target, "docs", ".gdignore")), false, "the game's docs untouched");
});

// --- An existing game NESTED below the target root is located, never guessed ---
const PHASER_PKG = { name: "g", dependencies: { phaser: "^4.0.0" } };
const readCfg = (root) =>
  JSON.parse(readFileSync(join(root, ".playdreams", "config.json"), "utf8"));

test("CLI: one engine project a level down is recorded as gameDir <sub>, mode subdir", () => {
  const target = makeTempDir("cli-nested-");
  putJson(target, "apps/game/package.json", PHASER_PKG);
  const stdout = execFileSync(
    process.execPath,
    [INSTALL_CLI, target, "--engine", "web", "--no-tools", "--no-trial"],
    { windowsHide: true, encoding: "utf8", stdio: "pipe", input: "", env: keyEnv() },
  );
  assert.match(stdout, /found the web project in apps\/game\//);
  const cfg = readCfg(target);
  assert.equal(cfg.gameDir, "apps/game");
  assert.equal(cfg.gameDirMode, "subdir");
});

test("CLI: several nested candidates record NOTHING and print the --game-dir command", () => {
  const target = makeTempDir("cli-nested-many-");
  putJson(target, "a/package.json", PHASER_PKG);
  putJson(target, "b/package.json", PHASER_PKG);
  const r = spawnSync(
    process.execPath,
    [INSTALL_CLI, target, "--engine", "web", "--no-tools", "--no-trial"],
    { windowsHide: true, encoding: "utf8", input: "", env: keyEnv() },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /2 web projects below the target — not guessing/);
  assert.match(r.stderr, /--engine web --game-dir a/);
  const cfg = readCfg(target);
  assert.equal(cfg.gameDirMode, undefined, "no mode recorded");
  assert.ok(cfg.gameDir === undefined || cfg.gameDir === ".", "no subdir recorded");
});

const cli = (target, ...args) =>
  spawnSync(process.execPath, [INSTALL_CLI, target, "--no-tools", ...args], {
    windowsHide: true,
    encoding: "utf8",
    env: keyEnv(),
  });

test("CLI: a missing engine or --host with another name writes nothing", () => {
  for (const [args, words] of [
    [["--engine", "web", "--host", "claude"], /for Codex\. Leave out --host/],
    [[], /declares no engine/],
  ]) {
    const target = makeTempDir("cli-codex-no-");
    const r = cli(target, ...args);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, words);
    assert.deepEqual(readdirSync(target), []);
  }
});

test("CLI: remove, install, copy var/ back: the ledger is there and no file for Codex", () => {
  const target = makeTempDir("cli-codex-");
  const ledger = ".playdreams/var/state/scope-state.json";
  const text = (rel) => readFileSync(join(target, rel), "utf8");
  assert.equal(cli(target, "--engine", "web").status, 0);
  putJson(target, ledger, { lane: "prototype" });
  const backupRoot = join(makeTempDir("cli-codex-bak-"), "b");
  eject({ root: target, apply: true, noGitCheck: true, backupRoot });
  const yes = cli(target, "--engine", "web", "--host", "codex");
  assert.equal(yes.status, 0, yes.stderr);
  cpSync(join(backupRoot, ".playdreams/var"), join(target, ".playdreams/var"), { recursive: true });
  assert.equal(JSON.parse(text(ledger)).lane, "prototype");
  assert.equal(cli(target, "--force").status, 0);
  assert.ok(existsSync(join(target, ".playdreams/commands/civi.md")));
  for (const rel of [".claude", ".mcp.json", "CLAUDE.md"])
    assert.ok(!existsSync(join(target, rel)), rel);
});
