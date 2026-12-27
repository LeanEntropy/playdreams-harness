// An update can keep an older plugin folder (an edited studio file holds its whole group back), so
// this host must start with the one the last release shipped (plan 2026-12-23, 3.10 and Task 7).
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const RELEASE = "v1.211.0";
const PLUGIN = ".playdreams/studio-plugins/characters";
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const git = (args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
const tagged = git(["cat-file", "-e", `${RELEASE}:${PLUGIN}/plugin.json`]).status === 0;

test(`the host starts with the plugin folder of ${RELEASE}`, {
  skip: tagged ? false : `no tag ${RELEASE} in this checkout`,
}, () => {
  const root = makeTempDir("old-plugin-");
  cpSync(join(ROOT, ".playdreams/scripts"), join(root, ".playdreams/scripts"), {
    recursive: true,
    filter: (path) => !/node_modules|\.test\.mjs$/.test(path),
  });
  const archive = join(root, "old.tar");
  assert.equal(git(["archive", "--format=tar", "-o", archive, RELEASE, "--", PLUGIN]).status, 0);
  const unpacked = spawnSync("tar", ["-xf", "old.tar"], { cwd: root, windowsHide: true });
  assert.equal(unpacked.status, 0, "tar");
  const run = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import("./.playdreams/scripts/project-tabs.mjs");
         console.log(JSON.stringify({ actions: m.projectActions.map((a) => a.name), routes: [...m.projectRoutes.keys()] }));`,
    ],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  assert.equal(run.status, 0, run.stderr);
  const { actions, routes } = JSON.parse(run.stdout.trim().split("\n").at(-1));
  assert.ok(actions.includes("char_publish"));
  assert.ok(routes.includes("POST plugin/characters/publish"));
  assert.equal(routes.includes("POST plugin/characters/publish-plan"), false, "the old folder");
});
