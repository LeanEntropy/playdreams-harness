import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveGodotBin } from "./godot-bin.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("explicit Godot paths take priority over PATH, GODOT_BIN first", () => {
  const onPath = () => assert.fail("explicit setting should short-circuit lookup");
  const env = { GODOT_BIN: "/bin/main", GODOT_EDITOR_PATH: "/bin/editor" };
  assert.equal(resolveGodotBin({ env, onPath }), "/bin/main");
  assert.equal(resolveGodotBin({ env: { ...env, GODOT_BIN: "" }, onPath }), "/bin/editor");
});

test("look up godot, godot4 and godot.exe in order, then report no binary", () => {
  const onPath = (c) => (c === "godot" ? "/x/godot" : null);
  assert.equal(resolveGodotBin({ env: {}, onPath }), "/x/godot");
  for (const name of ["godot4", "godot.exe", null]) {
    const tried = [];
    const bin = resolveGodotBin({
      env: {},
      onPath: (cmd) => {
        tried.push(cmd);
        return cmd === name ? name : null;
      },
    });
    assert.equal(bin, name);
    assert.deepEqual(tried, ["godot", "godot4", "godot.exe"].slice(0, name === "godot4" ? 2 : 3));
  }
});

test("default lookup uses the supplied PATH without spawning the binary", () => {
  const dir = makeTempDir("pd-bin-");
  const bin = join(dir, process.platform === "win32" ? "godot4.exe" : "godot4");
  writeFileSync(bin, "fixture", { mode: 0o755 });
  assert.equal(resolveGodotBin({ env: { PATH: dir, PATHEXT: ".exe" } }), bin);
  assert.equal(resolveGodotBin({ env: { PATH: "" } }), null);
});
