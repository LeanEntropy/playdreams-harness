// Release output stays out of git; everything a release is made from stays in it. Asked of git
// itself, under both ignore files: this repo's own and the block the installer writes for a web game.
import assert from "node:assert/strict";
import nodeFs, { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { harnessGitignoreLines, readEngineGitignoreFragment } from "../install-into.mjs";
import { HARNESS_ROOT } from "../paths.mjs";
import { spawnSync } from "./env-child.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const IGNORED = [
  "release/my-game/builds/web-20261223T100000000Z/site/index.html",
  "release/my-game/builds/web-20261223T100000000Z/manifest.json",
  "release/my-game/builds/.tmp-1-ab/game/.env",
  "release/my-game/builds/android-29800000/app-release.aab",
  "release/my-game/mobile/www/index.html",
  "release/my-game/mobile/node_modules/x/index.js",
];
const KEPT = [
  "release/my-game/release.json",
  "release/my-game/mobile/package.json",
  "release/my-game/mobile/package-lock.json",
  "release/my-game/mobile/capacitor.config.json",
  "release/my-game/mobile/android/app/build.gradle",
  "release/my-game/mobile/android/app/playdreams.gradle",
  "release/my-game/mobile/android/app/src/main/AndroidManifest.xml",
  "release/my-game/mobile/android/app/src/main/java/com/x/MainActivity.java",
  "release/my-game/mobile/android/gradle/wrapper/gradle-wrapper.jar",
  // A game may have its own folders with these names.
  "prototypes/my-game/src/builds/list.ts",
  "prototypes/my-game/public/www/a.html",
];

// Another engine's project ships without engines/web/, and with none of these rules.
const skip =
  !nodeFs.existsSync(join(HARNESS_ROOT, ".playdreams/engines/web")) && "not a web project";
const web = readEngineGitignoreFragment(nodeFs, HARNESS_ROOT, "web");
const installed = harnessGitignoreLines(web).join("\n");
const sources = [["the installer's block for a web game", installed]];
const own = join(HARNESS_ROOT, ".gitignore");
if (nodeFs.existsSync(own)) sources.push(["this project's .gitignore", readFileSync(own, "utf8")]);

for (const [name, body] of sources)
  test(`${name}: builds and www are ignored, release sources are kept`, { skip }, () => {
    const root = makeTempDir("relignore-");
    const git = (...args) =>
      spawnSync("git", args, { cwd: root, encoding: "utf8", env: spawnEnvForTests() });
    assert.equal(git("init", "-q").status, 0);
    writeFileSync(join(root, ".gitignore"), body);
    for (const f of [...IGNORED, ...KEPT]) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      writeFileSync(join(root, f), "x");
    }
    const ignored = (f) => git("check-ignore", "-q", "--no-index", f).status === 0;
    assert.deepEqual(
      IGNORED.filter((f) => !ignored(f)),
      [],
      "these must be ignored",
    );
    assert.deepEqual(KEPT.filter(ignored), [], "these must be kept");
  });

test("projects on other engines get no release rules", () => {
  assert.ok(!harnessGitignoreLines([]).some((l) => l.includes("release/")));
});
