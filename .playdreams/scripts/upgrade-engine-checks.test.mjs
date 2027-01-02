// $upgrade-engine's checks: which Godot they use, which templates count, and accepted failures.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { IMPORT_CLI_SPEC } from "./godot-import.mjs";
import { readVerified } from "./lib/engine-version.mjs";
import { parseRunnerArgs } from "./lib/runner-cli.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SMOKE_CLI_SPEC } from "./run-smoke-cli.mjs";
import { coerceVersion, defaultRunCheck, parseArgs, runUpgrade } from "./upgrade-engine.mjs";

const CFG = ".playdreams/config.json";
function project(declared = "4.7") {
  const root = makeTempDir("upgrade-checks-");
  for (const d of [".playdreams", "tests", "addons/gut"])
    mkdirSync(join(root, d), { recursive: true });
  writeFileSync(
    join(root, CFG),
    JSON.stringify({ engine: "godot", engineVersions: { godot: declared } }),
  );
  writeFileSync(
    join(root, "project.godot"),
    `config_version=5\n[application]\nconfig/features=PackedStringArray("${declared}")\n`,
  );
  return root;
}
const recorded = (root) => JSON.parse(readFileSync(join(root, CFG), "utf8")).engineVersions.godot;
const BIN = "C:/godot/4.8.1/godot.exe";
const active = () => ({ majorMinor: "4.8", patch: "1", full: "4.8.1.stable", bin: BIN });
const pass = () => ({ ok: true, tail: "" });

test("every check gets the Godot program that was checked", () => {
  const calls = [];
  const runCheck = (_root, args) => {
    calls.push(args);
    return pass();
  };
  runUpgrade({ root: project(), version: "4.8", active, runCheck });
  assert.equal(calls.length, 3);
  for (const args of calls) assert.deepEqual(args.slice(-2), ["--godot-bin", BIN]);
});

test("the check scripts take --godot-bin", () => {
  for (const spec of [IMPORT_CLI_SPEC, SMOKE_CLI_SPEC]) {
    const p = parseRunnerArgs(["--godot-bin", BIN], spec);
    assert.deepEqual([p.error, p.flags["godot-bin"]], [null, BIN]);
  }
});

test("the templates are those of the program's exact version, patch included", () => {
  const r = runUpgrade({ root: project(), version: "4.8", active, runCheck: pass });
  assert.match(r.message, /templates dir: 4\.8\.1\.stable/);
  assert.match(r.message, /Install the 4\.8\.1\.stable export templates/);
});

test("a patch version can be asked for, and must be the program's", () => {
  assert.equal(coerceVersion("4.7.1").full, "4.7.1.stable");
  assert.equal(coerceVersion("4.7.0").full, "4.7.stable");
  const ok = runUpgrade({ root: project(), version: "4.8.1", active, runCheck: pass });
  assert.equal(ok.ok, true, ok.message);
  const no = runUpgrade({ root: project(), version: "4.8.2", active, runCheck: pass });
  assert.equal(no.ok, false);
  assert.match(no.message, /active Godot binary is 4\.8\.1/);
});

test("defaultRunCheck hands back the check's JSON result, also a long one", () => {
  const root = makeTempDir("upgrade-run-");
  writeFileSync(
    join(root, "check.mjs"),
    'console.log(JSON.stringify({ status: "ran", output: "x".repeat(3e6) })); process.exitCode = 1;',
  );
  const r = defaultRunCheck(root, ["check.mjs"]);
  assert.equal(r.ok, false);
  assert.equal(r.result?.output.length, 3e6);
  assert.ok(r.tail.length < 5000, "the tail stays short");
});

test("defaultRunCheck: the tail is readable lines, never the raw JSON", () => {
  const root = makeTempDir("upgrade-run-");
  const out = { status: "ran", errors: ["SCRIPT ERROR: boom"], output: "one\ntwo" };
  writeFileSync(
    join(root, "check.mjs"),
    `console.log(${JSON.stringify(JSON.stringify(out))}); process.exitCode = 1;`,
  );
  const { tail } = defaultRunCheck(root, ["check.mjs"]);
  assert.equal(tail, "status: ran\nSCRIPT ERROR: boom\none\ntwo");
});

test("defaultRunCheck: the check belongs to the chosen project, not to the session's", () => {
  const root = makeTempDir("upgrade-run-");
  writeFileSync(
    join(root, "check.mjs"),
    "console.log(JSON.stringify({ dir: process.env.HARNESS_PROJECT_DIR }));",
  );
  assert.equal(defaultRunCheck(root, ["check.mjs"]).result.dir, root);
});

test("a time limit says 'did not finish', in every check, and nothing is written", () => {
  const cut = {
    import: { status: "timeout" },
    smoke: { status: "import_unverifiable", import: { status: "timeout" } },
    gut: { status: "timeout" },
  };
  for (const [id, result] of Object.entries(cut)) {
    const root = project();
    const runCheck = (_root, args) => {
      const is = args.includes("--record-tests")
        ? "gut"
        : /import/.test(args[0])
          ? "import"
          : "smoke";
      return is === id ? { ok: false, tail: "still running", result } : pass();
    };
    const r = runUpgrade({ root, version: "4.8", active, runCheck });
    assert.equal(r.ok, false);
    assert.match(r.message, new RegExp(`the ${id} check did not finish`));
    assert.match(r.message, new RegExp(`${id}: did not finish`));
    assert.doesNotMatch(r.message, /failed/);
    assert.equal(recorded(root), "4.7");
  }
});

test("what a passed import warned about is shown", () => {
  const warnings = ["Godot crashed while closing, after the import had finished"];
  const runCheck = (_root, args) =>
    /import/.test(args[0]) ? { ...pass(), result: { status: "complete", warnings } } : pass();
  const r = runUpgrade({ root: project(), version: "4.8", active, runCheck });
  assert.equal(r.ok, true);
  assert.match(r.message, /import: pass — Godot crashed while closing/);
});

const ID = "tests/test_android.gd::test_scan";
const suite = {
  status: "ran",
  output:
    "= Run Summary\nres://tests/test_android.gd\n- test_scan\n    [Failed]:  no template\nTotals\n",
  errors: [],
  warnings: { ok: true },
  collected: { tests: 2667, failing: 1 },
};
const oneFails = (_root, args) =>
  args.includes("--record-tests") ? { ok: false, tail: "tail", result: suite } : pass();

test("one failing test: shown by name with the command to accept it; nothing written", () => {
  const root = project();
  const r = runUpgrade({ root, version: "4.8", active, runCheck: oneFails });
  assert.equal(r.ok, false);
  assert.match(r.message, /1 of 2667 tests failed:\n {2}- tests\/test_android\.gd::test_scan/);
  assert.ok(r.message.includes(`$upgrade-engine 4.8 --accept-failing "${ID}"`));
  assert.equal(recorded(root), "4.7");
});

test("a failing test the user accepted by name: promoted, and the name is recorded", () => {
  const root = project();
  const r = runUpgrade({ root, version: "4.8", active, runCheck: oneFails, acceptFailing: [ID] });
  assert.equal(r.ok, true, r.message);
  assert.equal(recorded(root), "4.8");
  assert.deepEqual(readVerified(root).godot["4.8"].accepted, { tests: [ID], errors: [] });
  assert.match(r.message, /gut: pass, with 1 failure the user accepted/);
});

test("accepting another name changes nothing", () => {
  const root = project();
  const acceptFailing = ["tests/test_x.gd::test_y"];
  const r = runUpgrade({ root, version: "4.8", active, runCheck: oneFails, acceptFailing });
  assert.equal(r.ok, false);
  assert.equal(recorded(root), "4.7");
});

test("no Godot: the message says what is wrong with GODOT_BIN", () => {
  const problem = () => "GODOT_BIN points at a program that does not exist: C:/gone.exe";
  const r = runUpgrade({ root: project(), version: "4.8", active: () => null, problem });
  assert.match(r.message, /does not exist: C:\/gone\.exe/);
});

test("parseArgs: --accept-failing repeats, --accept-errors", () => {
  assert.deepEqual(
    parseArgs(["4.7", "--accept-failing", "a::b", "--accept-failing", "c::d", "--accept-errors"]),
    { version: "4.7", downgrade: false, acceptFailing: ["a::b", "c::d"], acceptErrors: true },
  );
  assert.throws(() => parseArgs(["--accept-failing"]), /--accept-failing needs a test name/);
  assert.equal(parseArgs(["4.8", "--project", "C:/my game"]).project, "C:/my game");
  assert.throws(() => parseArgs(["--project"]), /--project needs a folder/);
});
