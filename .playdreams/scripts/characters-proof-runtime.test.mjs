// The earlier release's runtime the engine proofs import a new manifest with: real tag, recorded bytes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { RECORDED, releasedRuntime, replaceRuntime } from "./characters-proof-runtime.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const TAG = "v1.211.0";
const PLUGIN = ".playdreams/studio-plugins/characters";
const here = import.meta.dirname;
const pins = spawnSync("git", ["show", `${TAG}:${PLUGIN}/plugin.json`], {
  cwd: here,
  windowsHide: true,
});
const skip = pins.status === 0 ? false : `no tag ${TAG} in this checkout`;
const FOLDER = {
  godot: "engines/godot/addons/playdreams_characters",
  unity: "engines/unity/com.playdreams.characters",
};

test("the recorded runtimes are the released files, by that release's own pins", { skip }, () => {
  const { version, sha256 } = JSON.parse(pins.stdout);
  assert.equal(version, "0.169.0");
  for (const [engine, folder] of Object.entries(FOLDER)) {
    const { files, verdict } = releasedRuntime(TAG, engine);
    assert.equal(verdict, undefined);
    let pinned = 0;
    for (const [path, bytes] of files) {
      const pin = sha256[`${folder}/${path}`];
      if (!pin) continue;
      pinned++;
      assert.equal(createHash("sha256").update(bytes).digest("hex"), pin, path);
    }
    assert.ok(pinned >= 5, `${engine}: ${pinned} pinned`);
    const target = join(makeTempDir("old-runtime-"), "runtime");
    mkdirSync(target);
    writeFileSync(join(target, "newer.gd"), "x");
    replaceRuntime(target, files);
    assert.equal(existsSync(join(target, "newer.gd")), false);
    for (const [path, bytes] of files) assert.ok(readFileSync(join(target, path)).equals(bytes));
  }
});

test("no tag is unverifiable, other bytes fail, an unknown release is absent", { skip }, () => {
  const status = (tag, options) => releasedRuntime(tag, "godot", options).verdict.status;
  assert.equal(status(TAG, { cwd: makeTempDir("no-repo-") }), "unverifiable");
  assert.equal(status(TAG, { recorded: { [TAG]: { godot: "0".repeat(64) } } }), "fail");
  assert.equal(status("v0.0.1"), "absent");
  assert.ok(Object.isFrozen(RECORDED));
});
