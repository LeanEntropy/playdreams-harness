// $upgrade-engine <version> --report: what it finds, and that it changes nothing. No Godot runs.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "./env-child.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import {
  engineChanges,
  missingHere,
  nativePlugins,
  upgradeReport,
  versionPlaces,
} from "./upgrade-report.mjs";
import { listTree } from "./zip-file.mjs";

const SCRIPT = fileURLToPath(new URL("../upgrade-engine.mjs", import.meta.url));
const NOTES = fileURLToPath(
  new URL("../../engines/godot/agent-extensions/coding-standards.md", import.meta.url),
);
const put = (dir, files) => {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
};
const GAME = {
  ".playdreams/config.json": '{ "engineVersions": { "godot": "4.7" } }\n',
  "project.godot":
    'config_version=5\n\n[application]\n\nconfig/name="A"\nrun/main_scene="res://a.tscn"\nconfig/features=PackedStringArray("4.7", "Mobile")\n',
};
const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
};

test("engineChanges: every step between the two versions, from the harness's own notes", () => {
  const text = readFileSync(NOTES, "utf8");
  const heads = (from, to) =>
    engineChanges(text, from, to).map((s) => s.split("\n")[0].slice(0, 22));
  assert.deepEqual(heads("4.7", "4.8"), ["## Godot 4.7 → 4.8 del"]);
  assert.deepEqual(heads("4.6", "4.8"), ["## Godot 4.6 → 4.7 del", "## Godot 4.7 → 4.8 del"]);
  assert.deepEqual(heads(null, "4.8"), ["## Godot 4.7 → 4.8 del"]);
  assert.match(engineChanges(text, "4.8", "4.9").join(), /no list for Godot 4\.9 yet/);
  assert.match(engineChanges(text, "4.8", "4.8").join(), /already/);
  assert.match(engineChanges(text, "4.8", "4.7").join(), /older than the game's 4\.8/);
});

test("nativePlugins: what a .gdextension declares, and Android plugins by name", () => {
  const game = put(makeTempDir("report-plugins-"), {
    "addons/a/a.gdextension": '[configuration]\ncompatibility_minimum = "4.1"\n',
    "addons/b/b.gdextension": "[configuration]\ncompatibility_maximum = 4.7\n",
    "addons/c/c.gdextension": "[configuration]\n",
    "addons/shop/bin/Shop.release.aar": "x",
    "android/build/libs/release/godot-lib.aar": "x",
    ".playdreams/tools/tool.jar": "x",
  });
  const lines = nativePlugins(game, "4.8");
  assert.deepEqual(lines.slice(0, -1), [
    "addons/a/a.gdextension: from Godot 4.1",
    "addons/b/b.gdextension: up to 4.7. That leaves out 4.8",
    "addons/c/c.gdextension: names no Godot version",
    "Shop (Android): the file does not say which Godot it fits",
  ]);
  assert.match(lines.at(-1), /Ask each plugin's author/);
  assert.deepEqual(nativePlugins(makeTempDir("report-none-"), "4.8"), ["none found"]);
});

test("versionPlaces: the project's files, the Android template and CI lines, without their text", () => {
  const root = put(makeTempDir("report-places-"), {
    ...GAME,
    "android/build/build.gradle": "x",
    "android/.build_version": "4.7.1.stable\n",
    ".git/HEAD": "ref: refs/heads/main\n",
    ".github/workflows/build.yml":
      "uses: actions/checkout@v4.2\nenv:\n  GODOT_VERSION: 4.7.1 # a private note\n  OTHER: 4.7\n",
    ".gitlab-ci.yml": "version: 4.7\n",
  });
  const lines = versionPlaces(root, root, "4.8");
  const text = lines.join("\n");
  assert.match(text, /project\.godot: \$upgrade-engine changes it/);
  assert.match(text, /config\.json: \$upgrade-engine changes it/);
  assert.match(text, /template of Godot 4\.7\.1\.stable\. Replace it: .*android-template-replace/);
  assert.match(text, /build\.yml:3 \(4\.7\.1\): change it yourself/);
  assert.equal(lines.filter((l) => /yml/.test(l)).length, 1);
  assert.doesNotMatch(text, /private note/);
});

test("missingHere: ignored inputs that only the main checkout has, by name", () => {
  const base = makeTempDir("report-wt-");
  const main = put(join(base, "main"), {
    ...GAME,
    ".gitignore": "addons/paid/\n*.so\nexport_presets.cfg\n.env\n.godot/\n",
    "addons/open/open.gd": "x",
  });
  git(main, "init", "-q");
  git(main, "add", "-A");
  git(main, "commit", "-q", "-m", "a");
  const tree = join(base, "tree");
  git(main, "worktree", "add", "-q", tree);
  put(main, {
    "addons/paid/a.gd": "x",
    "addons/open/bin/lib.so": "x",
    "export_presets.cfg": "x",
    ".env": "A=made-up\n",
    ".godot/cache": "x",
  });
  assert.equal(missingHere(main, main), null, "not a worktree");
  const lines = missingHere(tree, tree);
  assert.deepEqual(lines.slice(0, 3).sort(), [
    "addons/open/bin/: copy it",
    "addons/paid/: copy it",
    "export_presets.cfg: copy it",
  ]);
  assert.match(lines[3], /^\.env: not needed here/);
  assert.equal(lines.length, 4);
  assert.doesNotMatch(lines.join(), /made-up/);
  put(tree, { "addons/paid/a.gd": "x", "addons/open/bin/lib.so": "x", "export_presets.cfg": "x" });
  put(tree, { ".env": "" });
  assert.deepEqual(missingHere(tree, tree), ["nothing"]);
  const failed = missingHere(tree, tree, { git: () => ({ status: null }) });
  assert.match(failed.join(), /git did not list/);
});

test("the command: needs no Godot, changes no project file, and never stops the move", () => {
  const root = put(makeTempDir("report-cli-"), {
    ...GAME,
    ".playdreams/engines/godot/agent-extensions/coding-standards.md": readFileSync(NOTES, "utf8"),
  });
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args, "--project", root], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, HARNESS_PROJECT_DIR: root, GODOT_BIN: join(root, "no-godot") },
    });
  const before = listTree(root);
  const r = run("4.8", "--report");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Before moving from Godot 4\.7 to 4\.8/);
  assert.match(r.stdout, /## Godot 4\.7 → 4\.8 deltas/);
  assert.doesNotMatch(r.stdout, / {2}Godot: /);
  const own = (files) => files.filter((f) => !f.startsWith(".playdreams/var/"));
  assert.deepEqual(own(listTree(root)), own(before));
  assert.equal(readFileSync(join(root, "project.godot"), "utf8"), GAME["project.godot"]);
  const noVersion = run("--report");
  assert.equal(noVersion.status, 2);
  assert.match(noVersion.stderr, /--report needs a version/);
  assert.equal(upgradeReport({ root, game: root, version: "4.2" }).ok, false);
});
