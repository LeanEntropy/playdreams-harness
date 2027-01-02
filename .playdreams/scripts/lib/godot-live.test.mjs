import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { liveGodot } from "./godot-live-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const none = () => null;
const SCRIPTS = fileURLToPath(new URL("../", import.meta.url));
const LIVE_FILES = [
  "characters-godot-import-motion-live.test.mjs",
  "characters-godot-import-rigs-live.test.mjs",
  "characters-godot-preview-live.test.mjs",
  "characters-godot-republish-live.test.mjs",
  "export-windows-live.test.mjs",
  "feature-checks-live.test.mjs",
  "figma/figma-godot-engine.test.mjs",
  "jen-import-presets-live.test.mjs",
  "run-capture-shot-live.test.mjs",
  "run-capture-window-live.test.mjs",
  "save-recipe-safety.test.mjs",
];

test("not requested: an ordinary skip that says how to ask", () => {
  assert.match(liveGodot({ env: {}, onPath: none }).skip, /PD_GODOT_LIVE=1/);
  assert.match(liveGodot({ env: { GODOT_BIN: " " }, onPath: none }).skip, /PD_GODOT_LIVE=1/);
  assert.match(liveGodot({ env: {}, onPath: none, optIn: false }).skip, /no Godot.*GODOT_BIN/);
});

test("requested and found: it runs, from GODOT_BIN or from PATH", () => {
  const bin = join(makeTempDir("godot-live-"), "godot.exe");
  writeFileSync(bin, "");
  const live = { PD_GODOT_LIVE: "1" };
  assert.deepEqual(liveGodot({ env: { ...live, GODOT_BIN: bin }, onPath: none }), {
    bin,
    skip: false,
  });
  const onPath = (name) => (name === "godot" ? bin : null);
  assert.deepEqual(liveGodot({ env: live, onPath }), { bin, skip: false });
  assert.deepEqual(liveGodot({ env: { ...live, GODOT_BIN: "godot" }, onPath }), {
    bin,
    skip: false,
  });
  // An engine alone does not start the slow opt-in proofs; a test that needs no opt-in runs.
  assert.match(liveGodot({ env: { GODOT_BIN: bin }, onPath: none }).skip, /PD_GODOT_LIVE=1/);
  assert.equal(liveGodot({ env: { GODOT_BIN: bin }, onPath: none, optIn: false }).skip, false);
});

test("requested and missing: it fails, naming the path", () => {
  const gone = join(makeTempDir("godot-live-"), "gone.exe");
  for (const optIn of [true, false]) {
    const env = { GODOT_BIN: gone };
    assert.throws(
      () => liveGodot({ env, onPath: none, optIn }),
      (e) => e.message.includes(gone) && /GODOT_BIN/.test(e.message),
    );
  }
  assert.throws(
    () => liveGodot({ env: { GODOT_EDITOR_PATH: gone }, onPath: none }),
    /GODOT_EDITOR_PATH.*gone\.exe/,
  );
  assert.throws(
    () => liveGodot({ env: { PD_GODOT_LIVE: "1" }, onPath: none }),
    /PD_GODOT_LIVE=1.*GODOT_BIN is not set.*PATH/,
  );
});

test("every live Godot test uses this gate, and fails rather than skips on a missing engine", () => {
  const using = readdirSync(SCRIPTS, { recursive: true })
    .map((f) => String(f).replaceAll("\\", "/"))
    .filter((f) => f.endsWith(".test.mjs") && !/node_modules|godot-live\.test/.test(f))
    .filter((f) => /PD_GODOT_LIVE|liveGodot\(/.test(readFileSync(join(SCRIPTS, f), "utf8")));
  assert.deepEqual(using.sort(), LIVE_FILES);
  const gone = join(makeTempDir("godot-live-"), "gone.exe");
  const env = { ...process.env, GODOT_BIN: gone, PD_GODOT_LIVE: "1" };
  delete env.NODE_TEST_CONTEXT; // a nested run reports for itself
  for (const f of using) {
    assert.ok(existsSync(join(SCRIPTS, f)));
    const r = spawnSync(process.execPath, ["--test", join(SCRIPTS, f)], {
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.notEqual(r.status, 0, `${f} must fail`);
    assert.ok(r.stdout.includes("gone.exe"), `${f} names the path: ${r.stdout.slice(0, 400)}`);
  }
});
