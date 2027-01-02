// The C# half of the test integrity audit: what counts as code, a test, an assertion and a skip in an
// NUnit file. Each weakening has its own case; the unchanged, grown and reformatted files are controls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hollowReason, integrityViolations, snapshotText } from "./test-integrity.mjs";
import { lex } from "./test-lexer.mjs";
import { csClasses } from "./test-lexer-cs.mjs";

const CS = `using NUnit.Framework;
namespace Game.Tests {
  public class StreakTests {
    [Test] // AC: R1.1
    public void Grace() {
      Assert.AreEqual(
        2,
        Streak.After(new[] { 1, 0, 1 }));
    }
    [TestCase(1, "a, b)")]
    [TestCase(2, "c")]
    public void Named(int n, string s) { StringAssert.Contains(s, Streak.Name(n)); }
    [UnityTest] public IEnumerator Later() { yield return null; CollectionAssert.IsEmpty(x[0]); LogAssert.Expect(LogType.Error, "bad"); }
    [TestCase(3, ExpectedResult = 9)] public int Square(int n) => n * n;
    [NUnit.Framework.TestAttribute, Category("slow")] public void Throws() { Assert.Throws<System.ArgumentException>(() => Streak.After(null)); }
  }
}
`;
const audit = (after, before = CS) =>
  integrityViolations("T.cs", snapshotText(before, "T.cs"), after);
const kinds = (after, before) => audit(after, before).map((v) => v.kind);

test("C#: the snapshot holds every test, parameter set and whole assertion", () => {
  const s = snapshotText(CS, "Assets/T.cs");
  assert.equal(s.unparsed, null);
  assert.deepEqual(s.tests, [
    "Grace",
    'Named [TestCase(1,"a, b)")]',
    'Named [TestCase(2,"c")]',
    "Later",
    "Square [TestCase(3,ExpectedResult=9)]",
    "Throws",
  ]);
  assert.deepEqual(s.asserts, [
    "Square [TestCase(3,ExpectedResult=9)]",
    "Assert.AreEqual(2,Streak.After(new[]{1,0,1}))",
    "StringAssert.Contains(s,Streak.Name(n))",
    "CollectionAssert.IsEmpty(x[0])",
    'LogAssert.Expect(LogType.Error,"bad")',
    "Assert.Throws<System.ArgumentException>(()=>Streak.After(null))",
  ]);
  assert.equal(s.skips, 0);
  assert.equal(hollowReason(s), null);
});

test("C# controls: unchanged, grown and reformatted files are clean", () => {
  assert.deepEqual(kinds(CS), []);
  const more = CS.replace(
    "    [Test] //",
    "    [Test] public void More() { Assert.Pass; Assert.IsTrue(a); }\n    [Test] //",
  );
  assert.deepEqual(kinds(more), []);
  assert.deepEqual(kinds(CS.replace("(\n        2,\n        Streak", "(2, Streak")), []);
  assert.deepEqual(kinds(CS.replaceAll("\n", "\r\n")), []);
});

test("C#: every kind of weakening is reported", () => {
  assert.deepEqual(kinds(CS.replace("        2,\n", "        0,\n")), ["assert-removed"]);
  const looser = CS.replace("StringAssert.Contains(s, Streak.Name(n))", "Assert.IsTrue(true)");
  assert.match(audit(looser)[0].detail, /StringAssert\.Contains\(s,Streak\.Name\(n\)\)/);
  const cut = audit(CS.replace('    [TestCase(2, "c")]\n', ""));
  assert.deepEqual(
    cut.map((v) => v.kind),
    ["test-removed"],
  );
  assert.match(cut[0].detail, /TestCase\(2,"c"\)/);
  assert.deepEqual(kinds(CS.replace("ExpectedResult = 9", "ExpectedResult = 0")), [
    "test-removed",
    "assert-removed",
  ]);
  assert.deepEqual(kinds(CS.replace("    [Test] // AC", "    // [Test] AC")), ["test-removed"]);
  assert.ok(kinds(CS.replace("Assert.AreEqual(", "// Assert.AreEqual(")).length > 0);
  assert.deepEqual(kinds(`/*\n${CS}*/`).filter((k) => k === "test-removed").length, 6);
  assert.deepEqual(kinds(null), ["deleted"]);
});

test("C#: every marker that stops a test from running or failing is a skip", () => {
  const body = (code) => CS.replace("Grace() {", `Grace() { ${code}`);
  for (const after of [
    CS.replace("[Test] //", '[Test, Ignore("later")] //'),
    CS.replace("  public class", '  [Ignore("all")] public class'),
    CS.replace("[Test] //", "[Test] [Explicit] //"),
    CS.replace("[UnityTest]", "[UnityTest][UnityPlatform(RuntimePlatform.PS5)]"),
    body('Assert.Ignore("x");'),
    body("Assert.Inconclusive();"),
    body("Assert.Pass();"),
    body("Assume.That(false);"),
    body("LogAssert.ignoreFailingMessages = true;"),
  ])
    assert.deepEqual(kinds(after), ["skip-added"], after.slice(0, 200));
  const inCase = kinds(CS.replace('(2, "c")', '(2, "c", Ignore = "x")'));
  assert.ok(inCase.includes("skip-added"));
  assert.deepEqual(kinds(body("LogAssert.ignoreFailingMessages = false;")), []);
  const only = snapshotText("class A { [Test] public void X() { Assert.Pass(); } }", "a.cs");
  assert.match(hollowReason(only), /no assertion/);
});

test("C# strings, characters and comments are never code", () => {
  const Q = '"""';
  const literals = [
    '"Assert.Fail()"',
    '"\\" Assert.Fail()"',
    '@"c:\\ ""Assert.Fail()"""',
    '@"two\nlines Assert.Fail()"',
    '$"{{ {d["Assert.Fail()"]} }} {(a ? \'"\' : \'}\')} Assert.Fail()"',
    '$@"c:\\{x}"" Assert.Fail()"',
    '@$"{$"{y}"} Assert.Fail()"',
    `${Q}one "quoted" Assert.Fail()${Q}`,
    `$${Q}\n  {z} Assert.Fail()\n  ${Q}`,
    `$$${Q} "{ {{z}} Assert.Fail()${Q}`,
    "'\"'",
    "'\\''",
    "'\\u0022'",
    '"" /* Assert.Fail() */',
  ];
  for (const lit of literals) {
    const s = snapshotText(
      `class A { [Test] void X() { var s = ${lit}; Assert.IsNull(s); } }`,
      "a.cs",
    );
    assert.equal(s.unparsed, null, lit);
    assert.deepEqual(s.asserts, ["Assert.IsNull(s)"], lit);
    assert.deepEqual(s.tests, ["X"], lit);
  }
  const region = snapshotText(
    "#region Don't\nclass A { [Test] void X() { Assert.Fail(); } }\n#endregion",
    "a.cs",
  );
  assert.deepEqual(region.asserts, ["Assert.Fail()"], "a directive line is not code");
});

test("C# CONSERVATIVE: a file that cannot be read with confidence is unparseable", () => {
  for (const bad of [
    'var s = "open;\n',
    'var s = @"open;\n',
    'var s = $"{open";\n',
    'var s = """open"";\n',
    "var c = 'ab;\n",
    "/* open\n",
    "Assert.AreEqual(1, 2;\n",
    "#if NEVER\n#endif\n",
  ]) {
    assert.ok(snapshotText(`${CS}${bad}`, "T.cs").unparsed, bad);
    assert.deepEqual(kinds(`${CS}${bad}`), ["unparseable"], bad);
  }
});

test("csClasses: namespaces, nesting, records and generic constraints", () => {
  const of = (t) => csClasses(lex(t, "cs").masked);
  assert.deepEqual(of("namespace A.B { class C { class D {} } struct E {} } class F {}"), [
    "A.B.C",
    "A.B.C+D",
    "A.B.E",
    "F",
  ]);
  assert.deepEqual(
    of(
      "using X;\nnamespace A.B;\nclass C<T> : Base where T : class, new() { void M() { } }\nclass G {}",
    ),
    ["A.B.C", "A.B.G"],
  );
  assert.deepEqual(
    of('namespace A { namespace B { partial class C { string s = "class Z {"; } } }'),
    ["A.B.C"],
  );
});
