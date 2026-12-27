// The Unity runner adapter: test-first reads `unity-test.mjs`. The command is faked; the results files
// were recorded from Unity 6000.7.0f1 (__fixtures__/unity/test-run/).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { greenProblems, redProblems, runnerFor, runWithEvidence } from "./test-runners.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const fixture = (f) =>
  readFileSync(new URL(`../__fixtures__/unity/test-run/${f}`, import.meta.url), "utf8");
const FILE = "Assets/Tests/EditSamples.cs";
const ARGV = [process.execPath, ".playdreams/scripts/unity-test.mjs", "--project", "."];

function evidence({
  xml,
  code = 0,
  tail = "",
  tests = [FILE],
  text = fixture("EditSamples.cs.txt"),
}) {
  const root = makeTempDir("tru-");
  mkdirSync(join(root, "Assets/Tests"), { recursive: true });
  for (const t of tests) writeFileSync(join(root, t), text);
  const run = (argv, { timeoutMs }) => {
    assert.equal(argv.at(-2), "--results");
    assert.ok(timeoutMs > 1_800_000, "longer than unity-test.mjs's own limit");
    if (xml) writeFileSync(argv.at(-1), xml);
    return { code, tail };
  };
  return runWithEvidence(ARGV, { cwd: root, root, tests, run });
}

test("runnerFor: unity-test.mjs through node; it adds the results file and refuses one of yours", () => {
  const r = runnerFor(ARGV);
  assert.equal(r.id, "unity-test");
  assert.deepEqual(r.build("o.xml"), [...ARGV, "--results", "o.xml"]);
  assert.equal(runnerFor([...ARGV, "--timeout-ms", "1000"]).timeoutMs, 301_000);
  for (const mine of [["--results", "x"], ["--results=x"]])
    assert.match(runnerFor([...ARGV, ...mine]).unsupported, /drop --results/);
  assert.match(runnerFor(["Unity.exe", "-runTests"]).unsupported, /unity-test\.mjs/);
  assert.match(runnerFor([process.execPath, "x.mjs", "unity-test.mjs"]).unsupported, /unsupported/);
});

test("a failed assertion is a valid red; its cases carry the assembly and the parameters", () => {
  const ev = evidence({ xml: fixture("editmode.xml"), code: 1 });
  assert.deepEqual(redProblems(ev, [FILE]), []);
  assert.ok(
    ev.cases.some((c) => c.name.endsWith('.Cases(2,"x\\"y",7)') && c.failure === "assertion"),
  );
});

test("NEGATIVE CONTROL: exceptions alone are not a red", () => {
  const ev = evidence({ xml: fixture("editmode.xml"), code: 1 });
  const thrown = { ...ev, cases: ev.cases.filter((c) => c.failure !== "assertion") };
  assert.ok(thrown.cases.some((c) => c.failure === "error"));
  assert.match(redProblems(thrown, [FILE])[0], /no acceptance case failed on an ASSERTION/);
});

test("two parameter sets are two tests: green needs both", () => {
  const red = [2, 1].map((n) => ({ file: FILE, name: `G::T.Cases(${n})`, status: "fail" }));
  const pass = red.map((c) => ({ ...c, status: "pass" }));
  const ev = { runner: "unity-test", code: 0, tail: "", cases: pass };
  assert.deepEqual(greenProblems(ev, [FILE], red), []);
  assert.match(
    greenProblems({ ...ev, cases: pass.slice(1) }, [FILE], red)[0],
    /Cases\(2\)" did not run and pass/,
  );
});

test("no results file: the reason is unity-test.mjs's own", () => {
  const tail = "[unity-test] log: x\n[unity-test] UNVERIFIABLE: EditMode, no test ran\n";
  const ev = evidence({ code: 2, tail });
  for (const p of [redProblems(ev, [FILE]), greenProblems(ev, [FILE], [])])
    assert.match(p[0], /no test result: \[unity-test\] UNVERIFIABLE: EditMode, no test ran$/);
  assert.match(redProblems(evidence({ code: 1 }), [FILE])[0], /no case report/);
  assert.match(redProblems(evidence({ xml: "<test-run" }), [FILE])[0], /damaged/);
});

test("a named test file that is gone is a problem, not a crash", () => {
  const root = makeTempDir("tru-");
  const run = (argv) => {
    writeFileSync(argv.at(-1), fixture("editmode-pass.xml"));
    return { code: 0, tail: "" };
  };
  const ev = runWithEvidence(ARGV, { cwd: root, root, tests: [FILE], run });
  assert.match(greenProblems(ev, [FILE], [])[0], /test file not found: .*EditSamples\.cs/);
});

test("a class in no named file, or in two, is refused", () => {
  const xml = fixture("editmode.xml");
  const none = evidence({ xml, code: 1, text: "class Other {}" });
  assert.match(redProblems(none, [FILE])[0], /no named test file declares that class/);
  const two = [FILE, "Assets/Tests/Copy.cs"];
  assert.match(redProblems(evidence({ xml, code: 1, tests: two }), two)[0], /two named files/);
});
