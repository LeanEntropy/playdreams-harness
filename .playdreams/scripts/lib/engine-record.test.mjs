import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parseArgs, runUpgrade } from "../upgrade-engine.mjs";
import {
  fixRecord,
  wrongRecord,
  wrongRecordContext,
  wrongRecordStatusLine,
  wrongRecordText,
} from "./engine-record.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const CFG = ".playdreams/config.json";
const MAP = ".playdreams/engine-maps/godot.json";
const STATE = ".playdreams/var/state/scope-state.json";
// The state the old session-start hook left behind: the game went back to 4.7, the record did not.
function hit({ game = "4.7", record = "4.8", gate = "resolved", config = record } = {}) {
  const root = makeTempDir("engine-record-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(
    "project.godot",
    `config_version=5\n[application]\nrun/main_scene="res://m.tscn"\nconfig/features=PackedStringArray("${game}", "Mobile")\n`,
  );
  put(CFG, JSON.stringify({ engine: "godot", engineVersions: { godot: config } }));
  put(MAP, JSON.stringify({ engine: "godot", engineVersion: record }));
  put(
    STATE,
    JSON.stringify({
      stage: "done",
      gates: {},
      engine: { engineGate: gate, engine: "godot", engineVersion: record },
    }),
  );
  return root;
}
const read = (root, rel) => readFileSync(join(root, rel), "utf8");
const versions = (root) => [
  JSON.parse(read(root, CFG)).engineVersions.godot,
  JSON.parse(read(root, MAP)).engineVersion,
  JSON.parse(read(root, STATE)).engine.engineVersion,
];
const W = { game: "4.7", record: "4.8" };
const active = (majorMinor) => () => ({ majorMinor, patch: "1", full: `${majorMinor}.1.stable` });
const never = () => assert.fail("a check was started");

test("a record that differs from the game's file and the installed Godot is wrong", () => {
  assert.deepEqual(wrongRecord({ root: hit(), installed: "4.7" }), W);
  assert.deepEqual(wrongRecord({ root: hit({ config: "4.7" }), installed: "4.7" }), W);
  assert.equal(wrongRecord({ root: hit({ record: "4.7" }), installed: "4.7" }), null);
  // The game and the installed Godot disagree: that is the other message's case.
  assert.equal(wrongRecord({ root: hit(), installed: "4.8" }), null);
  assert.equal(wrongRecord({ root: hit(), installed: undefined }), null);
  // A gate nobody answered yet holds the harness's seed.
  const seed = hit({ gate: "pending", config: "4.7" });
  assert.equal(wrongRecord({ root: seed, installed: "4.7" }), null);
});

test("--fix-record corrects every record without a check and leaves the game's file alone", () => {
  const root = hit();
  const before = read(root, "project.godot");
  const r = runUpgrade({ root, fixRecord: true, active: active("4.7"), runCheck: never });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(versions(root), ["4.7", "4.7", "4.7"]);
  assert.equal(read(root, "project.godot"), before);
  assert.deepEqual(r.verified, [], "nothing was verified, so nothing is recorded as verified");
  assert.match(r.message, /record now says Godot 4\.7/);
  assert.match(fixRecord({ root, installed: "4.7" }).message, /already says Godot 4\.7/);
});

test("--fix-record writes nothing when the game and the installed Godot disagree", () => {
  const root = hit();
  const r = runUpgrade({ root, fixRecord: true, active: active("4.8"), runCheck: never });
  assert.equal(r.ok, false);
  assert.match(r.message, /files are on Godot 4\.7, but GODOT_BIN is Godot 4\.8/);
  assert.deepEqual(versions(root), ["4.8", "4.8", "4.8"]);
});

test("asking for the version the game is already on points to --fix-record, not --downgrade", () => {
  const root = hit();
  const r = runUpgrade({ root, version: "4.7", active: active("4.7"), runCheck: never });
  assert.equal(r.ok, false);
  assert.match(r.message, /\$upgrade-engine --fix-record/);
  assert.doesNotMatch(r.message, /--downgrade/);
});

test("a failed --downgrade still says that the record can be corrected without checks", () => {
  const runCheck = () => ({ ok: false, tail: "x" });
  const o = { root: hit(), version: "4.7", downgrade: true, active: active("4.7"), runCheck };
  assert.match(runUpgrade(o).message, /only the record says 4\.8: \$upgrade-engine --fix-record/);
});

test("the message: what is recorded, what is true, and that the user decides", () => {
  assert.equal(
    wrongRecordText(W),
    "The harness recorded Godot 4.8 for this game, but the game's files and this computer are on Godot 4.7. Nothing was changed. Say yes to correct the record ($upgrade-engine --fix-record; it takes a moment, runs no tests and changes no game file).",
  );
  assert.match(wrongRecordContext(W), /^\[engine\] The harness recorded .*ask the user first/);
  assert.match(wrongRecordStatusLine(W), /^engine record: .*--fix-record/);
  assert.equal(wrongRecordStatusLine(null), "");
});

test("parseArgs: --fix-record", () => {
  assert.equal(parseArgs(["--fix-record"]).fixRecord, true);
  assert.throws(() => parseArgs(["--fix-record", "4.7"]), /--fix-record takes no version/);
});
