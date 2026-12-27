// Runner adapters (plan 8.1 review fix #3): RED/GREEN evidence comes from the runner's own report of
// which named files and cases ran and which ASSERTIONS failed — never from an exit code alone.
// Real `node --test` spawns (no shell); GUT is exercised through its JUnit XML parser.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  greenProblems,
  hasRunner,
  parseGutJunit,
  redProblems,
  runnerFor,
  runWithEvidence,
} from "./test-runners.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NODE = process.execPath;
const ACCEPT = `import assert from "node:assert/strict";
import { test, describe } from "node:test";
import { total } from "../src/total.mjs";
describe("cart", () => {
  test("totals the items", () => { assert.equal(total([2, 3]), 5); });
});
`;

function project(impl = "export const total = () => 0;\n") {
  const root = makeTempDir("tr-");
  mkdirSync(join(root, "tests"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "tests/total.test.mjs"), ACCEPT);
  writeFileSync(join(root, "src/total.mjs"), impl);
  return root;
}
const tests = ["tests/total.test.mjs"];
const ev = (root, argv, t = tests) => runWithEvidence(argv, { cwd: root, root, tests: t });

test("hasRunner: every engine but Unity; an unknown or absent engine keeps the rule", () => {
  assert.equal(hasRunner("unity"), false);
  for (const e of ["godot", "web", "unreal", null, undefined]) assert.equal(hasRunner(e), true);
});

test("REVIEW #3: a command that is not a supported runner is UNSUPPORTED, never evidence", () => {
  const flagged = [NODE, "-e", "process.exit(process.env.TF_FLAG ? 1 : 0)"];
  assert.match(runnerFor(flagged).unsupported, /unsupported test runner/);
  const root = project();
  const r = ev(root, flagged);
  assert.match(redProblems(r, tests)[0], /unsupported test runner/);
  assert.match(greenProblems(r, tests, [])[0], /unsupported test runner/);
});

test("node --test: a real assertion failure on the missing behaviour is a valid RED, with the case named", () => {
  const root = project();
  const r = ev(root, [NODE, "--test", "tests/total.test.mjs"]);
  assert.deepEqual(redProblems(r, tests), []);
  assert.deepEqual(r.cases, [
    { file: tests[0], name: "cart > totals the items", status: "fail", failure: "assertion" },
  ]);
  writeFileSync(
    join(root, "src/total.mjs"),
    "export const total = (xs) => xs.reduce((a, b) => a + b, 0);\n",
  );
  const g = ev(root, [NODE, "--test", "tests/total.test.mjs"]);
  assert.deepEqual(greenProblems(g, tests, r.cases), [], "the same case ran and passed");
});

test("REVIEW #3: a red whose command never runs the NAMED file is refused (zero cases from it)", () => {
  const root = project();
  writeFileSync(
    join(root, "tests/other.test.mjs"),
    'import { test } from "node:test";\ntest("o", () => { throw new Error("x"); });\n',
  );
  const r = ev(root, [NODE, "--test", "tests/other.test.mjs"]);
  assert.match(
    redProblems(r, tests).join("\n"),
    /tests\/total\.test\.mjs: no test case from this file ran/,
  );
});

test("REVIEW #3: an import failure is an INFRASTRUCTURE failure, not a red", () => {
  const root = project();
  writeFileSync(
    join(root, "tests/total.test.mjs"),
    ACCEPT.replace("../src/total.mjs", "../src/missing.mjs"),
  );
  const r = ev(root, [NODE, "--test", "tests/total.test.mjs"]);
  assert.match(redProblems(r, tests).join("\n"), /tests\/total\.test\.mjs: infrastructure failure/);
});

test("a thrown error that is not an assertion is not a red for the right reason", () => {
  const root = project("export const total = () => { throw new TypeError('nope'); };\n");
  const r = ev(root, [NODE, "--test", "tests/total.test.mjs"]);
  assert.match(redProblems(r, tests).join("\n"), /no acceptance case failed on an ASSERTION/);
});

test("GREEN requires every red-recorded case to RUN and PASS: a removed or skipped case fails", () => {
  const red = [
    { file: tests[0], name: "cart > totals the items", status: "fail", failure: "assertion" },
  ];
  const skipped = {
    runner: "node-test",
    code: 0,
    cases: [{ ...red[0], status: "skip", failure: null }],
  };
  assert.match(greenProblems(skipped, tests, red).join("\n"), /did not run and pass/);
  const renamed = {
    runner: "node-test",
    code: 0,
    cases: [{ ...red[0], name: "other", status: "pass" }],
  };
  assert.match(greenProblems(renamed, tests, red).join("\n"), /did not run and pass/);
  const none = { runner: "node-test", code: 0, cases: [] };
  assert.match(greenProblems(none, tests, red).join("\n"), /no test case from this file ran/);
  const noReport = { runner: "node-test", code: 0, cases: null };
  assert.match(greenProblems(noReport, tests, red).join("\n"), /no case report/);
});

test("GUT: the adapter adds a JUnit report; the parser maps res:// suites to named files", () => {
  const argv = [
    "godot",
    "--headless",
    "-s",
    "addons/gut/gut_cmdln.gd",
    "-gtest=res://tests/test_streak.gd",
    "-gexit",
  ];
  const r = runnerFor(argv);
  assert.equal(r.id, "gut");
  assert.ok(r.build("/tmp/j.xml").at(-1).startsWith("-gjunit_xml_file="));
  assert.match(runnerFor(argv.slice(0, -1)).unsupported, /-gexit/);
  // Captured verbatim from a real Godot 4.7.1 + GUT 9.6.0 `-gtest=... -gexit -gjunit_xml_file=` run.
  const xml = readFileSync(
    new URL("../__fixtures__/test-runners/gut-9.6.junit.xml", import.meta.url),
    "utf8",
  );
  assert.deepEqual(
    parseGutJunit(xml).map((c) => [c.file, c.name, c.status, c.failure]),
    [
      ["tests/test_streak.gd", "test_grace", "fail", "assertion"],
      ["tests/test_streak.gd", "test_ok", "pass", null],
      ["tests/test_streak.gd", "test_later", "skip", null],
      ["tests/test_streak.gd", "test_hollow", "skip", null],
      ["tests/test_streak.gd", "test_throws", "fail", "error"],
      ["tests/test_streak.gd", "TestReset > test_resets", "fail", "assertion"],
    ],
  );
  const root = makeTempDir("tr-gut-");
  const fake = (built) => {
    writeFileSync(built.at(-1).slice("-gjunit_xml_file=".length), xml);
    return { code: 1, tail: "" };
  };
  const named = ["game/tests/test_streak.gd"];
  const e = runWithEvidence(argv, { cwd: root, root, tests: named, run: fake });
  assert.equal(e.cases.length, 6);
  assert.equal(e.cases[0].file, named[0]);
  assert.deepEqual(redProblems(e, named), []);
  // GUT's "Unexpected Errors:" (a missing method, push_error) alone is not a red.
  const errorsOnly = { ...e, cases: e.cases.filter((c) => c.failure !== "assertion") };
  assert.match(redProblems(errorsOnly, named)[0], /no acceptance case failed on an ASSERTION/);
  // A .gutconfig.json junit_xml_timestamp renames the report junit_<unix time>.xml.
  const stamped = runWithEvidence(argv, {
    cwd: root,
    root,
    tests: named,
    run: (built) => {
      const out = built.at(-1).slice("-gjunit_xml_file=".length);
      writeFileSync(out.replace(/junit\.xml$/, "junit_1796125372.303.xml"), xml);
      return { code: 1, tail: "" };
    },
  });
  assert.equal(stamped.cases.length, 6);
  // A parse error: GUT skips the script, exits 0 and writes an empty report.
  const empty =
    '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="GutTests" failures="0" tests="0" >\n  </testsuites>';
  const skipped = runWithEvidence(argv, {
    cwd: root,
    root,
    tests: named,
    run: (built) => {
      writeFileSync(built.at(-1).slice("-gjunit_xml_file=".length), empty);
      return { code: 0, tail: "" };
    },
  });
  assert.match(redProblems(skipped, named)[0], /no test case from this file ran.*infrastructure/);
  const noImport = {
    runner: "gut",
    code: 0,
    tail: "Some GUT class_names have not been imported.",
    cases: null,
  };
  assert.match(redProblems(noImport, named)[0], /no case report.*--import/);
  const missingBinary = runWithEvidence(argv, {
    cwd: root,
    root,
    tests: named,
    run: () => ({ code: null, tail: "ENOENT" }),
  });
  assert.match(redProblems(missingBinary, named)[0], /did not run/);
});
