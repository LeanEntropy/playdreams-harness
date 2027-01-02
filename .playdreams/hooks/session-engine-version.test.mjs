// A session start NEVER changes the game's engine version: with another Godot on this computer it
// says so once and leaves every project file byte for byte as it was. Real hook, own fixtures; the
// Godot "binary" is an empty file whose version comes from the version cache, so nothing is run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { runUpgrade } from "../scripts/upgrade-engine.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STORES = {
  "project.godot":
    'config_version=5\n[application]\nrun/main_scene="res://m.tscn"\nconfig/features=PackedStringArray("4.7", "GL Compatibility")\n',
  ".playdreams/config.json": '{"engine":"godot","engineVersions":{"godot":"4.7"}}',
  ".playdreams/engine-maps/godot.json": '{"engine":"godot","engineVersion":"4.7"}',
  ".playdreams/var/state/scope-state.json":
    '{"stage":"done","gates":{},"engine":{"engineGate":"resolved","engine":"godot","engineVersion":"4.7"}}',
};

function released(installed) {
  const root = makeTempDir("session-engine-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  for (const [rel, text] of Object.entries(STORES)) put(rel, text);
  const bin = join(root, "bin", "godot.exe");
  put("bin/godot.exe", "");
  const cache = { bin, mtime: statSync(bin).mtimeMs, version: { ...installed, bin } };
  put(".playdreams/var/state/engine-version-cache.json", JSON.stringify(cache));
  return { root, bin };
}
function start({ root, bin }, script) {
  const env = { ...process.env, HARNESS_PROJECT_DIR: root, GODOT_BIN: bin, NO_COLOR: "1" };
  delete env.HARNESS_ENGINE_AUTORECONCILE;
  const r = spawnSync(process.execPath, [join(HERE, script)], {
    windowsHide: true,
    cwd: root,
    input: '{"source":"startup"}',
    encoding: "utf8",
    env: { ...env, HARNESS_TELEMETRY_AUTOSEND: "false" },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
const unchanged = (root) => {
  for (const [rel, text] of Object.entries(STORES))
    assert.equal(readFileSync(join(root, rel), "utf8"), text, `${rel} was changed`);
};
const V48 = { majorMinor: "4.8", patch: null, status: "stable", full: "4.8.stable" };

for (const script of ["session-dispatch.mjs", "engine-version-sync.mjs"])
  test(`${script}: a 4.7 game with Godot 4.8 installed: nothing changes, it is said once`, () => {
    const p = released(V48);
    assert.match(start(p, script), /This game is on Godot 4\.7, but this computer has Godot 4\.8/);
    unchanged(p.root);
    assert.doesNotMatch(start(p, script), /This game is on Godot|export templates/);
    unchanged(p.root);
  });

test("the user sees the message on screen; the agent is told to ask", () => {
  const out = JSON.parse(start(released(V48), "session-dispatch.mjs"));
  assert.match(out.systemMessage, /\[PlayDreams\] This game is on Godot 4\.7.*Nothing was changed/);
  assert.doesNotMatch(out.systemMessage, /Agent:/);
  assert.match(out.hookSpecificOutput.additionalContext, /ask the user which one; never decide/);
});

test("the status command keeps showing the difference, and changes nothing", () => {
  const p = released(V48);
  start(p, "session-dispatch.mjs");
  const cli = join(HERE, "..", "scripts", "scope-state.mjs");
  const env = { ...process.env, HARNESS_PROJECT_DIR: p.root, GODOT_BIN: p.bin };
  for (let i = 0; i < 2; i++) {
    const o = { cwd: p.root, encoding: "utf8", env };
    const r = spawnSync(process.execPath, [cli, "--status"], { ...o, windowsHide: true });
    assert.match(r.stdout, /^engine version: the game is on Godot 4\.7, this computer has.* 4\.8/m);
  }
  unchanged(p.root);
});

test("a patch difference stays silent", () => {
  const p = released({ majorMinor: "4.7", patch: "1", status: "stable", full: "4.7.1.stable" });
  assert.doesNotMatch(start(p, "session-dispatch.mjs"), /This game is on Godot/);
  unchanged(p.root);
});

test("a record left on 4.8 by the old hook: said once, kept in the status, nothing changes", () => {
  const V47 = { majorMinor: "4.7", patch: "1", status: "stable", full: "4.7.1.stable" };
  const p = released(V47);
  const rel = ".playdreams/var/state/scope-state.json";
  const wrong = STORES[rel].replace('"4.7"', '"4.8"');
  writeFileSync(join(p.root, rel), wrong);
  const said = /The harness recorded Godot 4\.8 for this game/;
  assert.match(JSON.parse(start(p, "session-dispatch.mjs")).systemMessage, said);
  assert.doesNotMatch(start(p, "session-dispatch.mjs"), said);
  assert.equal(readFileSync(join(p.root, rel), "utf8"), wrong);
  const env = { ...process.env, HARNESS_PROJECT_DIR: p.root, GODOT_BIN: p.bin };
  const cli = join(HERE, "..", "scripts", "scope-state.mjs");
  const o = { cwd: p.root, encoding: "utf8", env };
  const status = () =>
    spawnSync(process.execPath, [cli, "--status"], { ...o, windowsHide: true }).stdout;
  assert.match(status(), /^engine record: The harness recorded Godot 4\.8.*--fix-record/m);
  // The one yes: this command, and only it, corrects the record. The game's file stays as it is.
  const r = runUpgrade({ root: p.root, fixRecord: true, active: () => V47 });
  assert.ok(r.ok, r.message);
  assert.equal(JSON.parse(readFileSync(join(p.root, rel), "utf8")).engine.engineVersion, "4.7");
  assert.equal(readFileSync(join(p.root, "project.godot"), "utf8"), STORES["project.godot"]);
  assert.doesNotMatch(status(), /engine record:/);
});
