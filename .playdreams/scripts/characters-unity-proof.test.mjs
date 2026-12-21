import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runProof } from "./characters-unity-proof.mjs";
import { CHECKS, judgeChecks, judgeRun, parseResults } from "./characters-unity-proof-checks.mjs";
import { EDIT_CLASS, PLAY_CLASS, proofFiles } from "./characters-unity-proof-cs.mjs";
import { runUnity, testArgs } from "./characters-unity-proof-run.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";

const IDS = [
  "import",
  "digest",
  "body-clips",
  "face-clip",
  "head-offset",
  "eye-atlas",
  "socket",
  "loadout",
  "springs",
];
const PACKAGE = [
  [
    "EditMode",
    "PlayDreams.Characters.Tests.SpringReferenceTests.FoxTailMatchesStudioSolverWithinMeasuredTolerance",
  ],
  [
    "PlayMode",
    "PlayDreams.Characters.Tests.CharacterRuntimeTests.LoadoutSwapsLeaveOneItemAfterTheFrame",
  ],
];

const cdata = (s) => `<![CDATA[${s}]]>`;
function caseXml(name, result = "Passed", { message = "", output = "" } = {}) {
  const body = [
    message && `<failure><message>${cdata(message)}</message></failure>`,
    output && `<output>${cdata(output)}</output>`,
  ].filter(Boolean);
  const head = `<test-case id="1" name="${name.split(".").at(-1)}" fullname="${name}" result="${result}"`;
  return body.length ? `${head}>${body.join("")}</test-case>` : `${head} />`;
}
function xml(cases) {
  const passed = cases.filter((c) => c.includes('result="Passed"')).length;
  return `<?xml version="1.0" encoding="utf-8"?>\n<test-run id="2" total="${cases.length}" passed="${passed}" failed="${cases.length - passed}">\n<test-suite>${cases.join("\n")}</test-suite></test-run>`;
}
function goodResults(override = {}) {
  const per = { EditMode: [], PlayMode: [] };
  for (const c of CHECKS) {
    const o = override[c.id];
    if (o === "missing") continue;
    per[c.mode].push(
      o
        ? caseXml(c.test, "Failed", { message: `${c.id} broke\n  at stack` })
        : caseXml(c.test, "Passed", { output: `noise\nPD_DETAIL ${c.id} measured\n` }),
    );
  }
  for (const [mode, name] of PACKAGE)
    per[mode].push(caseXml(name, override.package === name ? "Failed" : "Passed"));
  return { EditMode: parseResults(xml(per.EditMode)), PlayMode: parseResults(xml(per.PlayMode)) };
}

test("parseResults reads each test case's full name, result, failure message and output", () => {
  const r = parseResults(
    xml([
      caseXml("A.B.Ok", "Passed", { output: "PD_DETAIL fine &amp; dandy" }),
      caseXml("A.B.Bad", "Failed", { message: "Expected: 1\n  But was: 2" }),
      caseXml("A.B.Skip", "Skipped"),
    ]),
  );
  assert.equal(r.total, 3);
  assert.equal(r.passed, 1);
  assert.deepEqual(
    r.cases.map((c) => [c.name, c.result]),
    [
      ["A.B.Ok", "Passed"],
      ["A.B.Bad", "Failed"],
      ["A.B.Skip", "Skipped"],
    ],
  );
  assert.equal(r.cases[1].message, "Expected: 1\n  But was: 2");
  assert.match(r.cases[0].output, /PD_DETAIL/);
  assert.equal(parseResults("not xml"), null);
  assert.equal(parseResults(""), null);
});

test("the checks are the nine, each bound to one distinct named proof test that exists in the C#", () => {
  assert.deepEqual(
    CHECKS.map((c) => c.id),
    IDS,
  );
  assert.equal(new Set(CHECKS.map((c) => c.test)).size, CHECKS.length);
  const files = proofFiles();
  const cs = Object.entries(files)
    .filter(([p]) => p.endsWith(".cs"))
    .map(([, t]) => t)
    .join("\n");
  for (const c of CHECKS) {
    const method = c.test.split(".").at(-1);
    const cls = c.mode === "EditMode" ? EDIT_CLASS : PLAY_CLASS;
    assert.ok(c.test.startsWith(`${cls}.`), c.test);
    const attr = c.mode === "EditMode" ? "[Test]" : "[UnityTest]";
    assert.match(
      cs,
      new RegExp(`\\${attr.slice(0, -1)}\\]\\s+public (?:void|IEnumerator) ${method}\\(\\)`),
      c.test,
    );
  }
  const editAsm = JSON.parse(
    files[Object.keys(files).find((p) => p.includes("EditMode/") && p.endsWith(".asmdef"))],
  );
  assert.deepEqual(editAsm.includePlatforms, ["Editor"]);
  assert.ok(editAsm.references.includes("PlayDreams.Characters.Editor"));
});

test("every check passes only when its named test passed, with the test's PD_DETAIL as detail", () => {
  const checks = judgeChecks({ results: goodResults(), imported: 3, expected: 3 });
  assert.deepEqual(
    checks.map((c) => c.id),
    [...IDS, "package-tests"],
  );
  assert.ok(
    checks.every((c) => c.status === "pass"),
    JSON.stringify(checks),
  );
  assert.equal(checks.find((c) => c.id === "springs").detail, "springs measured");
  assert.match(checks.at(-1).detail, /2 package test\(s\) passed \(EditMode 1, PlayMode 1\)/);
});

test("each check fails on its own failed or missing test, and on nothing else", () => {
  for (const id of IDS)
    for (const how of ["failed", "missing"]) {
      const checks = judgeChecks({ results: goodResults({ [id]: how }), imported: 3, expected: 3 });
      const bad = checks.filter((c) => c.status !== "pass").map((c) => c.id);
      assert.deepEqual(bad, [id], `${id} ${how}`);
      const detail = checks.find((c) => c.id === id).detail;
      assert.match(detail, how === "failed" ? new RegExp(`Failed: ${id} broke$`) : /did not run/);
    }
});

test("no results XML, a failed package test, or a wrong import count fails the proof", () => {
  const none = judgeChecks({ results: {}, imported: 3, expected: 3 });
  assert.ok(none.every((c) => c.status === "fail"));
  const pkg = judgeChecks({
    results: goodResults({ package: PACKAGE[1][1] }),
    imported: 3,
    expected: 3,
  });
  assert.deepEqual(
    pkg.filter((c) => c.status === "fail").map((c) => c.id),
    ["package-tests"],
  );
  for (const imported of [null, 2]) {
    const c = judgeChecks({ results: goodResults(), imported, expected: 3 });
    assert.deepEqual(
      c.filter((x) => x.status === "fail").map((x) => x.id),
      ["import"],
    );
  }
});

const DONE_QUIT = "...\nExiting batchmode successfully now!\n";
const DONE_TESTS = "...\nTest run completed. Exiting with code 2 (Failed). Run completed.\n";

test("a run is evidence only with a fresh log, its completion marker and (for tests) the results XML", () => {
  const ok = parseResults(xml([caseXml("A.B", "Passed")]));
  const quit = (o) =>
    judgeRun({ kind: "quit", logStatus: "ok", log: DONE_QUIT, exitCode: 0, ...o });
  const tests = (o) =>
    judgeRun({ kind: "tests", logStatus: "ok", log: DONE_TESTS, exitCode: 2, results: ok, ...o });
  assert.equal(quit().status, "ok");
  assert.equal(
    tests().status,
    "ok",
    "failed tests still make a complete run; the checks judge them",
  );
  for (const logStatus of ["missing", "stale", "unreadable"])
    assert.equal(quit({ logStatus, log: "" }).status, "unverifiable", logStatus);
  assert.equal(quit({ log: "no marker" }).status, "unverifiable");
  assert.equal(tests({ log: "no marker" }).status, "unverifiable");
  assert.equal(tests({ results: null }).status, "unverifiable", "no pass without the results XML");
  assert.equal(
    quit({ logStatus: "missing", log: "", spawnError: "ENOENT" }).status,
    "unverifiable",
  );
  const ex = quit({ exitCode: 1, log: "InvalidDataException: Digest mismatch for x\n" });
  assert.equal(ex.status, "fail");
  assert.match(ex.reason, /Unity exited 1: InvalidDataException: Digest mismatch/);
  assert.equal(
    quit({ log: `No valid Unity Editor license found\n${DONE_QUIT}` }).reason,
    "activate a Unity licence",
  );
  const cs = quit({
    log: `Assets/X.cs(3,4): error CS0246: The type 'Y' could not be found\n${DONE_QUIT}`,
  });
  assert.equal(cs.status, "fail");
  assert.match(cs.reason, /CS0246/);
  const open = tests({
    log: `another Unity instance is running with this project open\n${DONE_TESTS}`,
  });
  assert.equal(open.status, "blocked");
  const pkg = quit({
    log: "An error occurred while resolving packages:\n  Project has invalid dependencies:\n    com.unity.cloud.gltfast: not found\n",
  });
  assert.equal(pkg.status, "fail");
  assert.match(pkg.reason, /needs network/);
});

test("runUnity checks the project lock first, deletes prior evidence and never reads a stale log", () => {
  const dir = makeProjectTempDir("cu-test-");
  try {
    const log = join(dir, "run.log");
    const results = join(dir, "results.xml");
    let spawned = 0;
    const locked = runUnity({
      unity: "Unity",
      args: [],
      logFile: log,
      lockPath: dir,
      deps: {
        lock: { listProcesses: () => [{ pid: 4242, command: `Unity.exe -projectPath "${dir}"` }] },
        spawn: () => spawned++,
      },
    });
    assert.equal(locked.status, "blocked");
    assert.equal(spawned, 0, "a locked project never launches Unity");
    const quiet = { listProcesses: () => [] };
    // A complete log and results from an earlier run: deleted before launch, so a run that writes
    // nothing has no evidence.
    writeFileSync(log, DONE_TESTS);
    writeFileSync(results, xml([caseXml("A.B", "Passed")]));
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(log, old, old);
    const silent = runUnity({
      unity: "Unity",
      args: testArgs(dir, "EditMode", results),
      logFile: log,
      results,
      lockPath: dir,
      deps: { lock: quiet, spawn: () => ({ status: 0 }) },
    });
    assert.equal(silent.status, "unverifiable");
    assert.match(silent.reason, /log is missing/);
    const writes = (logText, xmlText) => (_bin, args) => {
      assert.equal(args.at(-2), "-logFile");
      writeFileSync(args.at(-1), logText);
      if (xmlText) writeFileSync(results, xmlText);
      return { status: 0 };
    };
    const noXml = runUnity({
      unity: "Unity",
      args: [],
      logFile: log,
      results,
      lockPath: dir,
      deps: { lock: quiet, spawn: writes(DONE_TESTS, null) },
    });
    assert.equal(noXml.status, "unverifiable");
    const good = runUnity({
      unity: "Unity",
      args: [],
      logFile: log,
      results,
      lockPath: dir,
      deps: { lock: quiet, spawn: writes(DONE_TESTS, xml([caseXml("A.B", "Passed")])) },
    });
    assert.equal(good.status, "ok");
    assert.equal(good.results.cases[0].name, "A.B");
    const killed = runUnity({
      unity: "Unity",
      args: [],
      logFile: log,
      lockPath: dir,
      timeoutMs: 5,
      deps: { lock: quiet, spawn: () => ({ status: null, error: { code: "ETIMEDOUT" } }) },
    });
    assert.equal(killed.status, "unverifiable");
    assert.match(killed.reason, /timed out/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing Unity is unverifiable, never a pass, and nothing is published", async () => {
  const none = await runProof({ repoRoot: ".", characterId: "fox", deps: { unityBin: null } });
  assert.equal(none.verdict.status, "unverifiable");
  assert.equal(none.report, undefined);
  const scratch = makeProjectTempDir("cu-test-");
  try {
    const enoent = await runProof({
      repoRoot: ".",
      characterId: "fox",
      deps: {
        unityBin: "C:/no/Unity.exe",
        scratch,
        spawn: () => ({ status: null, error: { code: "ENOENT" } }),
      },
    });
    assert.equal(enoent.verdict.status, "unverifiable");
    assert.match(enoent.verdict.reason, /no Unity editor at/);
    assert.deepEqual(readdirSync(scratch).sort(), ["logs"], "nothing published");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the proof-only approval is unreachable from MCP and HTTP: only the proof runners import it", () => {
  const scripts = fileURLToPath(new URL(".", import.meta.url));
  const importers = [];
  const needle = /(?:from|import\()\s*["'][^"']*characters-godot-proof-publish/;
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name) && needle.test(readFileSync(p, "utf8")))
        importers.push(p.slice(scripts.length).replaceAll("\\", "/"));
    }
  };
  walk(scripts);
  walk(fileURLToPath(new URL("../studio-plugins/", import.meta.url)));
  const runners = ["characters-godot-proof.mjs", "characters-unity-proof.mjs"]; // + its own test
  assert.deepEqual(importers.sort(), [...runners, "characters-proof-scratch.test.mjs"].sort());
});
