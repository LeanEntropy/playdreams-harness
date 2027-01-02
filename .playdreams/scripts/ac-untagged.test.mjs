import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildUntaggedReport, findUntaggedTests } from "./ac-untagged.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "ac-coverage.mjs");

const GD = [
  "extends GutTest",
  "",
  "func test_health_clamps_at_zero() -> void:  # AC: 1-2-player-health/3",
  "\tassert_eq(1, 1)",
  "",
  "func test_damage_reduces_health() -> void:",
  "\t# AC: 4",
  "\tassert_eq(2, 2)",
  "",
  "func test_scratch_check_that_became_permanent() -> void:",
  "\tassert_true(true)",
  "",
  "func _helper() -> int:",
  "\treturn 1",
].join("\n");

test("findUntaggedTests: lists the one test no AC claims, with its 1-based line", () => {
  const out = findUntaggedTests(GD, "tests/test_player_health.gd");
  assert.deepEqual(out, [
    {
      file: "tests/test_player_health.gd",
      line: 10,
      testName: "test_scratch_check_that_became_permanent",
    },
  ]);
});

test("findUntaggedTests: a tag written ABOVE the func still counts as tagged", () => {
  const src = "# AC: 2\nfunc test_above() -> void:\n\tpass\n\nfunc test_bare() -> void:\n\tpass\n";
  assert.deepEqual(
    findUntaggedTests(src, "t.gd").map((u) => u.testName),
    ["test_bare"],
  );
});

test("findUntaggedTests: C# counts only attributed tests, never helper methods", () => {
  const cs = [
    "public class HealthTests {",
    "  [Test]",
    "  public void HealthClamps() { // AC: 1-2-player-health/3",
    "  }",
    "  [UnityTest]",
    "  public IEnumerator DamageReduces() {",
    "    yield return null;",
    "  }",
    "  private void Helper() {}",
    "}",
  ].join("\n");
  assert.deepEqual(
    findUntaggedTests(cs, "t.cs").map((u) => [u.testName, u.line]),
    [["DamageReduces", 6]],
  );
});

test("findUntaggedTests: TS it()/test() declarations", () => {
  const ts = "it('tagged', () => {}); // AC: 1\ntest('untagged', () => {});\n";
  assert.deepEqual(
    findUntaggedTests(ts, "t.ts").map((u) => u.testName),
    ["untagged"],
  );
});

test("buildUntaggedReport: walks the tests dir, always advisory, exits 0 through the CLI", () => {
  const root = makeTempDir("ac-untagged-");
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(join(root, "tests", "test_player_health.gd"), GD);
  const r = buildUntaggedReport({ root, testsDirs: [join(root, "tests")] });
  assert.equal(r.advisory, true);
  assert.equal(r.testsScanned, 1);
  assert.equal(r.untagged.length, 1);
  assert.equal(r.untagged[0].line, 10);

  const res = spawnSync(
    process.execPath,
    [CLI, "--untagged", "--root", root, "--tests", join(root, "tests")],
    { windowsHide: true, encoding: "utf8", env: spawnEnvForTests() },
  );
  assert.equal(res.status, 0, "advisory: exit 0 even with untagged tests");
  assert.match(res.stdout, /test_scratch_check_that_became_permanent/);
  assert.match(res.stdout, /test_player_health\.gd:10/);

  const js = spawnSync(
    process.execPath,
    [CLI, "--untagged", "--json", "--root", root, "--tests", join(root, "tests")],
    { windowsHide: true, encoding: "utf8", env: spawnEnvForTests() },
  );
  assert.equal(js.status, 0);
  const parsed = JSON.parse(js.stdout);
  assert.equal(parsed.untagged[0].testName, "test_scratch_check_that_became_permanent");
});
