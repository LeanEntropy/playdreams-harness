import assert from "node:assert/strict";
import { test } from "node:test";
import { syncEngineVersion } from "./engine-version-sync.mjs";

const V = { majorMinor: "4.8", full: "4.8.stable", bin: "/x/godot.exe" };
const M = { game: "4.7", computer: "4.8" };
const deps = (over = {}) => ({
  resolve: () => V,
  disagree: () => ({ osBin: null, envBin: "/x/godot.exe", disagree: false }),
  mismatch: () => null,
  first: () => true,
  templates: () => ({ ok: true, dir: "/t", expected: "4.8.stable" }),
  ...over,
});
const context = (over) => syncEngineVersion(deps(over)).context;

test("same version + templates present → nothing is said", () => {
  assert.deepEqual(syncEngineVersion(deps()), { context: "", screen: "" });
});
test("another version → one message for the user, the same with instructions for the agent", () => {
  const r = syncEngineVersion(deps({ mismatch: () => M }));
  assert.match(r.screen, /^This game is on Godot 4\.7.*4\.8.*Nothing was changed/);
  assert.match(r.context, /^\[engine\] This game is on Godot 4\.7.*ask the user/);
});
test("a pair of versions said before → silent, templates and untested lines included", () => {
  const r = syncEngineVersion(
    deps({
      mismatch: () => M,
      first: () => false,
      untested: () => "[engine] X",
      templates: () => ({ ok: false, dir: "/t", expected: "4.8.stable" }),
    }),
  );
  assert.deepEqual(r, { context: "", screen: "" });
});
test("bin disagreement is surfaced informationally (.env wins, nothing to fix)", () => {
  const out = context({
    disagree: () => ({ osBin: "/os/4.6.exe", envBin: "/env/4.7.exe", disagree: true }),
  });
  assert.match(out, /GODOT_BIN/);
  assert.match(out, /\/env\/4\.7\.exe/);
  assert.match(out, /ignored/i);
});
test("missing target templates → surfaced with the expected dir", () => {
  const out = context({ templates: () => ({ ok: false, dir: "/t", expected: "4.8.stable" }) });
  assert.match(out, /export templates/i);
  assert.match(out, /4\.8\.stable/);
});
test("no binary resolved → silent", () => {
  assert.equal(context({ resolve: () => null, mismatch: () => assert.fail("asked") }), "");
});
test("an untested engine line appears when the versions agree", () => {
  assert.equal(context({ untested: () => "[engine] X" }), "[engine] X");
});
test("a wrong record is said once, on screen and to the agent", () => {
  const w = { game: "4.8", record: "4.9" };
  const r = syncEngineVersion(deps({ record: () => w }));
  assert.match(r.screen, /^The harness recorded Godot 4\.9.*Nothing was changed/);
  assert.match(r.context, /ask the user first/);
  assert.equal(context({ record: () => w, firstRecord: () => false }), "");
});
test("a GODOT_BIN that is set but wrong is said", () => {
  const r = syncEngineVersion(deps({ resolve: () => null, problem: () => "GODOT_BIN points …" }));
  assert.deepEqual(r, { context: "[engine] GODOT_BIN points …", screen: "GODOT_BIN points …" });
});
