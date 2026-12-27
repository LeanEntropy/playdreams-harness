// unity-test.mjs: what one editor-closed test run proves. Unity is a fake that writes files recorded
// from Unity 6000.7.0f1 (__fixtures__/unity/test-run/). Logs marked "hand-written" were not recorded.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { judgeTestRun, parseArgs, projectProblem, runUnityTests } from "./unity-test.mjs";

const fixture = (f) =>
  readFileSync(new URL(`./__fixtures__/unity/test-run/${f}`, import.meta.url), "utf8");
const ok = (text) => ({ status: "ok", text });
const run = (o = {}) => ({
  log: ok(fixture("editmode-pass.log")),
  xml: ok(fixture("editmode-pass.xml")),
  exitCode: 0,
  spawnError: null,
  timedOut: false,
  ...o,
});

function project(manifest = { dependencies: { "com.unity.test-framework": "1.9.0" } }) {
  const root = makeTempDir("ut-");
  mkdirSync(join(root, "ProjectSettings"));
  mkdirSync(join(root, "Packages"));
  writeFileSync(join(root, "ProjectSettings/ProjectVersion.txt"), "m_EditorVersion: 6000.7.0f1\n");
  writeFileSync(join(root, "Packages/manifest.json"), JSON.stringify(manifest));
  return root;
}

test("a complete run passes, or fails with its cases", () => {
  const pass = judgeTestRun(run());
  assert.deepEqual(
    [pass.status, pass.tests, pass.reason],
    ["pass", true, "3 passed, 0 failed, 0 skipped"],
  );
  const fail = judgeTestRun(
    run({ log: ok(fixture("editmode.log")), xml: ok(fixture("editmode.xml")), exitCode: 2 }),
  );
  assert.deepEqual([fail.status, fail.tests, fail.cases.length], ["fail", true, 18]);
});

test("NEGATIVE CONTROL: nothing that is not a complete run is a pass or evidence", () => {
  const done = fixture("editmode-pass.log");
  const table = {
    "no tests (Unity exits 0)": [
      { log: ok(fixture("no-tests.log")), xml: ok(fixture("no-tests.xml")) },
      "unverifiable",
      /no test ran/,
    ],
    "compile error": [
      {
        log: ok(fixture("compile-error.log")),
        xml: { status: "missing", text: null },
        exitCode: 1,
      },
      "fail",
      /does not compile.*CS0103/,
    ],
    "compile error, exit 0 with results": [
      { log: ok(`${fixture("compile-error.log")}${done}`) },
      "fail",
      /does not compile/,
    ],
    "project open (hand-written)": [
      { log: ok(`another Unity instance is running with this project open\n${done}`) },
      "blocked",
      /open/,
    ],
    "licence (hand-written)": [
      { log: ok(`No valid Unity Editor license found. Please activate your license.\n${done}`) },
      "unverifiable",
      /licence/,
    ],
    "packages (hand-written)": [
      { log: ok("An error occurred while resolving packages:\n  a: not found\n"), exitCode: 1 },
      "unverifiable",
      /Package Manager/,
    ],
    "time-out": [{ timedOut: true, spawnError: "ETIMEDOUT" }, "unverifiable", /timed out/],
    "no Unity": [{ spawnError: "ENOENT" }, "unverifiable", /did not run/],
    refused: [{ refused: { status: "blocked", reason: "open" } }, "blocked", /open/],
    "old log": [{ log: { status: "stale", text: null } }, "unverifiable", /stale/],
    "old results": [{ xml: { status: "stale", text: null } }, "unverifiable", /stale/],
    "damaged results": [{ xml: ok("<test-run") }, "unverifiable", /damaged/],
    "no completion line": [{ log: ok("") }, "unverifiable", /completion/],
    "exit code disagrees": [{ exitCode: 2 }, "unverifiable", /does not fit/],
    killed: [{ exitCode: null }, "unverifiable", /abnormally/],
    "failures with exit 0": [{ xml: ok(fixture("editmode.xml")) }, "unverifiable", /does not fit/],
  };
  for (const [name, [o, status, reason]] of Object.entries(table)) {
    const v = judgeTestRun(run(o), { timeoutMs: 9 });
    assert.equal(v.status, status, name);
    assert.equal(v.tests, false, name);
    assert.match(v.reason, reason, name);
  }
  const skipped = fixture("editmode-pass.xml").replaceAll('result="Passed"', 'result="Skipped"');
  assert.equal(judgeTestRun(run({ xml: ok(skipped) })).status, "unverifiable", "all skipped");
});

test("projectProblem: a Unity project with the test package, direct or through the lock file", () => {
  assert.equal(projectProblem(project()), null);
  const bare = project({ dependencies: {} });
  assert.match(projectProblem(bare), /com\.unity\.test-framework is not installed/);
  const lock = { dependencies: { "com.unity.test-framework": { version: "1.9.0" } } };
  writeFileSync(join(bare, "Packages/packages-lock.json"), JSON.stringify(lock));
  assert.equal(projectProblem(bare), null);
  assert.match(projectProblem(makeTempDir("ut-")), /not a Unity project/);
});

test("the results file stays only when it is evidence, and an old one never does", () => {
  const go = (root, spawn, extra = {}) => {
    const results = join(root, "out", "r.xml");
    mkdirSync(join(root, "out"), { recursive: true });
    writeFileSync(results, fixture("editmode-pass.xml"));
    const v = runUnityTests({
      project: root,
      mode: "EditMode",
      filter: null,
      results,
      logFile: join(root, "logs", "l.log"),
      unity: "Unity",
      timeoutMs: 1000,
      deps: { lock: { listProcesses: () => [] }, spawn, ...extra },
    });
    return [v.status, existsSync(results)];
  };
  const writes = (log, xml, status) => (_bin, args) => {
    writeFileSync(args.at(-1), fixture(log));
    writeFileSync(args[args.indexOf("-testResults") + 1], fixture(xml));
    return { status };
  };
  assert.deepEqual(go(project(), writes("editmode-pass.log", "editmode-pass.xml", 0)), [
    "pass",
    true,
  ]);
  assert.deepEqual(go(project(), writes("editmode.log", "editmode.xml", 2)), ["fail", true]);
  assert.deepEqual(go(project(), writes("no-tests.log", "no-tests.xml", 0)), [
    "unverifiable",
    false,
  ]);
  assert.deepEqual(
    go(project(), () => ({ status: 0 })),
    ["unverifiable", false],
  );
  const never = () => assert.fail("launched");
  assert.deepEqual(go(project({ dependencies: {} }), never), ["unverifiable", false]);
  const root = project();
  const open = [{ pid: 7, command: `Unity.exe -projectPath "${root}"` }];
  assert.deepEqual(go(root, never, { lock: { listProcesses: () => open } }), ["blocked", false]);
});

test("parseArgs: a missing, unknown or empty argument is an error", () => {
  const good = ["--project", "p", "--mode", "PlayMode", "--results", "r.xml"];
  const env = { UNITY_EDITOR: "U" };
  assert.equal(parseArgs(good, env).options.mode, "PlayMode");
  assert.equal(parseArgs([...good, "--filter", "A.B"], env).options.filter, "A.B");
  assert.match(parseArgs(good, {}).error, /UNITY_EDITOR/);
  assert.match(parseArgs(good.slice(0, 4), env).error, /--results is required/);
  assert.match(parseArgs([...good, "--filtr", "A"], env).error, /unknown argument/);
  assert.match(parseArgs([...good, "--filter"], env).error, /needs a value/);
  assert.match(parseArgs([...good, "--timeout-ms", "soon"], env).error, /milliseconds/);
  assert.match(parseArgs([...good.slice(0, 3), "Edit", ...good.slice(4)], env).error, /--mode/);
});

test("CLI: exit 2 with a reason and no results file, without Unity", () => {
  const root = project({ dependencies: {} });
  const r = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("./unity-test.mjs", import.meta.url)),
      ...[
        "--project",
        root,
        "--mode",
        "EditMode",
        "--unity",
        "no/6000.8.1f1/x",
        "--log",
        join(root, "l"),
      ],
      ...["--results", join(root, "r.xml")],
    ],
    { encoding: "utf8", windowsHide: true, env: spawnEnvForTests() },
  );
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /\[unity-test\] UNVERIFIABLE: .*test-framework is not installed/);
  assert.match(r.stderr, /WARNING: this game is on Unity 6000\.7\.0f1, but .* 6000\.8\.1f1/);
});
