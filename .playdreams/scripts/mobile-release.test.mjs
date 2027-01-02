// The command itself. What `init` writes is tested in lib/mobile-init.test.mjs.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { MAJORS, resolveMajor } from "./lib/capacitor-majors.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { listSite } from "./lib/js-release-manifest.mjs";
import { gameManifest } from "./lib/mobile-init.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

const put = (file, body) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
};
function workspace() {
  const root = makeTempDir("mobrel-");
  put(join(root, "prototypes/my-game/package.json"), "{}\n");
  return root;
}
const mobile = (root, ...p) => join(root, "release/my-game/mobile", ...p);

function cli(root, args, nodeCmd = [process.execPath]) {
  const script = join(HARNESS_ROOT, ".playdreams/scripts/mobile-release.mjs");
  const [cmd, ...pre] = nodeCmd;
  const r = spawnSync(cmd, [...pre, script, ...args, "--root", root], {
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("CLI: plain refusals", () => {
  const root = workspace();
  assert.match(cli(root, ["init", "--id", "my-game"]).out, /--app-id/);
  assert.match(cli(root, ["ship", "--id", "my-game"]).out, /unknown command/);
  assert.match(cli(root, ["debug", "--id", "my-game"]).out, /release\.json/);
  assert.match(cli(root, ["debug", "--id", "my-game", "--serial", "x"]).out, /--install/);
  assert.match(cli(root, ["run", "--id", "my-game"]).out, /needs --live/);
  assert.match(cli(root, ["init", "--id", "nope", "--app-id", "com.a.b"]).out, /--source/);
});

// Downloads the real packages, so it runs on request: PD_TEST_CAPACITOR=1. Node 24 is needed for 9.
const nodeMajor = Number(process.versions.node.split(".")[0]);
for (const major of Object.keys(MAJORS).map(Number)) {
  const skip =
    (!process.env.PD_TEST_CAPACITOR && "downloads packages (set PD_TEST_CAPACITOR=1)") ||
    (nodeMajor < Number(MAJORS[major].node) && `needs Node ${MAJORS[major].node}`);
  test(`REAL NPM: init for Capacitor ${major}`, { skip, timeout: 600_000 }, () => {
    const root = workspace();
    const name = `Tom & Jerry's "Game" <1>`;
    const args = ["init", "--id", "my-game", "--app-id", "io.studio.mygame", "--name", name];
    const r = cli(root, [...args, "--capacitor", String(major), "--orientation", "portrait"]);
    assert.equal(r.code, 0, r.out);
    assert.equal(resolveMajor(mobile(root)).status, "pass");
    const xml = readFileSync(mobile(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
    assert.equal(xml, gameManifest(xml, "portrait"), "every edit reached the real template");
    const gradle = readFileSync(mobile(root, "android/capacitor.settings.gradle"), "utf8");
    assert.ok(!gradle.includes(".tmp-"), "no path into the temporary folder survives");
    const before = listSite(mobile(root), { skip: ["node_modules"] });
    assert.equal(cli(root, args).code, 0);
    assert.deepEqual(listSite(mobile(root), { skip: ["node_modules"] }), before);
  });
}
