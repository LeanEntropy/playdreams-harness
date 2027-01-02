// What a Unity results file proves, against files recorded from Unity 6000.7.0f1
// (__fixtures__/unity/test-run/README.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { linkCases, parseUnityResults } from "./unity-test-evidence.mjs";

const fixture = (f) =>
  readFileSync(new URL(`../__fixtures__/unity/test-run/${f}`, import.meta.url), "utf8");

const RESULTS = {
  'Cases(1,"a,b",0)': "pass",
  'Cases(2,"x\\"y",7)': "assertion",
  "Expected(3)": "pass",
  FailsAssert: "assertion",
  FrameFailsAssert: "assertion",
  FramePasses: "pass",
  FrameThrows: "error",
  Ignored: "skip",
  IgnoredInside: "skip",
  Inconclusive: "skip",
  LogsError: "error",
  MissingLog: "assertion",
  Passes: "pass",
  Throws: "error",
  UnityAssert: "error",
};

for (const [file, cls, assembly] of [
  ["editmode.xml", "EditSamples", "Game.EditTests"],
  ["playmode.xml", "PlaySamples", "Game.PlayTests"],
])
  test(`${file}: assembly, full name with parameters, and assertion or error per test`, () => {
    const cases = parseUnityResults(fixture(file));
    assert.equal(cases.length, 18);
    assert.ok(cases.every((c) => c.assembly === assembly));
    const own = cases.filter((c) => c.cls === `Game.Tests.${cls}`);
    assert.deepEqual(
      Object.fromEntries(
        own.map((c) => [c.name.slice(`Game.Tests.${cls}.`.length), c.failure ?? c.status]),
      ),
      RESULTS,
    );
    const by = (m) => cases.find((c) => c.method === m);
    assert.equal(by("InNested").cls, `Game.Tests.${cls}+Nested`);
    assert.equal(by("AfterSetUp").failure, "error", "a failed SetUp is not the test's assertion");
    assert.equal(by("AfterOneTime").failure, "error");
    assert.match(by("FailsAssert").message, /^a <grace> & "day"/);
  });

test("a run with no tests has no cases; a damaged or short file is no evidence", () => {
  assert.deepEqual(parseUnityResults(fixture("no-tests.xml")), []);
  const xml = fixture("editmode-pass.xml");
  assert.deepEqual(new Set(parseUnityResults(xml).map((c) => c.status)), new Set(["pass"]));
  for (const bad of [
    null,
    "",
    "not xml",
    xml.slice(0, -30),
    xml.replace('total="3"', 'total="4"'),
    xml.replace(/ total="3"/, ""),
  ])
    assert.equal(parseUnityResults(bad), null);
});

test("test output that looks like a result is not one (hand-written, not recorded from Unity)", () => {
  const fake = '<test-case fullname="A.Fake" classname="A" result="Passed" />';
  const xml = `<test-run total="1"><test-suite type="Assembly" name="X.dll"><test-case name="T" fullname="A.T" classname="A" result="Failed"><failure><message><![CDATA[no]]></message></failure><output><![CDATA[${fake}]]></output></test-case></test-suite></test-run>`;
  const cases = parseUnityResults(xml);
  assert.deepEqual(
    cases.map((c) => [c.assembly, c.name, c.failure]),
    [["X", "A.T", "assertion"]],
  );
});

test("linkCases: a test belongs to the named file that declares its class", () => {
  const cases = parseUnityResults(fixture("editmode.xml"));
  const files = [{ file: "Assets/EditSamples.cs", text: fixture("EditSamples.cs.txt") }];
  const r = linkCases(cases, files);
  assert.equal(r.cases.length, 18);
  assert.equal(r.cases[0].file, "Assets/EditSamples.cs");
  assert.ok(
    r.cases.some((c) => c.name === 'Game.EditTests::Game.Tests.EditSamples.Cases(1,"a,b",0)'),
  );
  const nested = { file: "N.cs", text: "namespace Game.Tests { class Other {} }" };
  assert.match(linkCases(cases, [nested]).problem, /no named test file declares that class/);
  const twice = { file: "P.cs", text: "namespace Game.Tests { partial class EditSamples {} }" };
  assert.match(
    linkCases(cases, [...files, twice]).problem,
    /two named files .*EditSamples\.cs, P\.cs/,
  );
  assert.match(linkCases(cases, [{ file: "B.cs", text: '"' }]).problem, /B\.cs cannot be read/);
});

test("linkCases: a generic test class (hand-written, not recorded from Unity)", () => {
  const c = { assembly: "X", name: "A.G<Int32>.T", cls: "A.G`1", status: "pass", failure: null };
  const files = [{ file: "G.cs", text: "namespace A; class G<T> { }" }];
  for (const cls of ["A.G`1", "A.G<Int32>"])
    assert.equal(linkCases([{ ...c, cls }], files).cases[0].file, "G.cs");
});
