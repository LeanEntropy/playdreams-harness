import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildReport,
  computeCoverage,
  parseAcceptanceCriteria,
  parseTestAcTags,
  storyKeyForTestFile,
} from "./ac-coverage.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "ac-coverage.mjs");

// A story with 4 checkable ACs. The section also carries a NON-numbered "N/A" note and a bullet —
// both must be ignored (they can never be "uncovered").
const STORY_4AC = `# Story 1.2: Player Health

## Acceptance Criteria

1. Health is clamped to [0, max].
2. Taking damage emits the health_changed signal.
3. Health never drops below zero.
4. Death fires once at zero health.

- N/A: the death VFX is non-testable (visual only).

## Tasks / Subtasks

- [ ] Task 1 (AC: 1)
`;

const stories = (root) => join(root, "docs", "stories");
const tests = (root) => join(root, "tests");

function tmpProject() {
  const root = makeTempDir("ac-cov-");
  mkdirSync(stories(root), { recursive: true });
  mkdirSync(tests(root), { recursive: true });
  return root;
}

// --- parseAcceptanceCriteria ------------------------------------------------------------------

test("parseAcceptanceCriteria: reads the numbered list under '## Acceptance Criteria'", () => {
  const acs = parseAcceptanceCriteria(STORY_4AC);
  assert.deepEqual(
    acs.map((a) => a.n),
    [1, 2, 3, 4],
  );
  assert.match(acs[2].text, /never drops below zero/);
});

test("parseAcceptanceCriteria: a non-numbered 'N/A' line is ignored, as is a numbered N/A", () => {
  assert.equal(parseAcceptanceCriteria(STORY_4AC).length, 4); // the "- N/A:" bullet did not count
  const acs = parseAcceptanceCriteria(
    "## Acceptance Criteria\n\n1. Real AC.\n2. N/A — not testable.\n",
  );
  assert.deepEqual(
    acs.map((a) => a.n),
    [1],
  );
});

test("parseAcceptanceCriteria: stops at the next heading; no section -> []", () => {
  assert.deepEqual(parseAcceptanceCriteria("## Tasks\n\n1. not an AC\n"), []);
  const acs = parseAcceptanceCriteria("## Acceptance Criteria\n1. A\n## Tasks\n2. B\n");
  assert.deepEqual(
    acs.map((a) => a.n),
    [1],
  );
});

// --- parseTestAcTags --------------------------------------------------------------------------

test("parseTestAcTags: keyed, bare, multi-number, and C#/TS comment forms", () => {
  const gd = [
    "func test_clamp() -> void: # AC: 1-2-player-health/1",
    "func test_signal() -> void:",
    "\t# AC: 2, 4",
    "\tassert_true(true)",
  ].join("\n");
  const tags = parseTestAcTags(gd, { storyKey: "1-2-player-health" });
  assert.deepEqual(
    tags.map((t) => [t.storyKey, t.n, t.testName]),
    [
      ["1-2-player-health", 1, "test_clamp"],
      ["1-2-player-health", 2, "test_signal"],
      ["1-2-player-health", 4, "test_signal"],
    ],
  );

  const cs = "[Test] public void HealthClamps() { } // AC: 1-2-player-health/3 */";
  assert.deepEqual(
    parseTestAcTags(cs).map((t) => [t.storyKey, t.n]),
    [["1-2-player-health", 3]],
  );
  const ts = 'test("clamps", () => {}); // AC: 5';
  assert.deepEqual(
    parseTestAcTags(ts).map((t) => [t.storyKey, t.n, t.testName]),
    [[null, 5, "clamps"]],
  );
});

test("parseTestAcTags: an untagged file yields no tags", () => {
  assert.deepEqual(parseTestAcTags("func test_x() -> void:\n\tassert_true(true)\n"), []);
});

// --- computeCoverage --------------------------------------------------------------------------

test("computeCoverage: tests tagging 1,2,4 of 4 ACs -> uncovered [3]", () => {
  const criteria = parseAcceptanceCriteria(STORY_4AC);
  const tags = [1, 2, 4].map((n) => ({ storyKey: "1-2-player-health", n, testName: `t${n}` }));
  const cov = computeCoverage({ criteria, tags, storyKey: "1-2-player-health" });
  assert.deepEqual(cov.uncovered, [3]);
  assert.deepEqual(cov.covered, [1, 2, 4]);
  assert.deepEqual(cov.tests[1], ["t1"]);
});

test("computeCoverage: a tag keyed to ANOTHER story does not cover this one", () => {
  const cov = computeCoverage({
    criteria: [{ n: 1, text: "a" }],
    tags: [{ storyKey: "9-9-other", n: 1, testName: "t" }],
    storyKey: "1-2-player-health",
  });
  assert.deepEqual(cov.uncovered, [1]);
});

test("storyKeyForTestFile: the file name carries the story key (test_ prefix stripped)", () => {
  const keys = ["1-2-player-health", "1-3-enemy-ai"];
  const hit = storyKeyForTestFile("tests/unit/test_1-2-player-health.gd", keys);
  assert.equal(hit, "1-2-player-health");
  assert.equal(storyKeyForTestFile("tests/unit/test_inventory.gd", keys), null);
});

// --- buildReport (fixtures on disk) ------------------------------------------------------------

test("buildReport: a bare 'AC: n' resolves against the test FILE's story key", () => {
  const root = tmpProject();
  try {
    writeFileSync(join(root, "docs/stories/1-2-player-health.md"), STORY_4AC);
    // Same 4 ACs on a SECOND story — the bare tags below must not leak onto it.
    writeFileSync(join(root, "docs/stories/1-3-enemy-ai.md"), STORY_4AC);
    writeFileSync(
      join(root, "tests/test_1-2-player-health.gd"),
      [
        "func test_clamp() -> void: # AC: 1",
        "func test_signal() -> void: # AC: 2",
        "func test_death() -> void: # AC: 4",
      ].join("\n"),
    );
    const r = buildReport({ root, storiesDirs: [stories(root)], testsDirs: [tests(root)] });
    const health = r.results.find((s) => s.storyKey === "1-2-player-health");
    const ai = r.results.find((s) => s.storyKey === "1-3-enemy-ai");
    assert.deepEqual(health.uncovered, [3], "bare tags bound to the file's story key");
    assert.deepEqual(ai.uncovered, [1, 2, 3, 4], "they did NOT leak onto the other story");
    assert.equal(r.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildReport: no story docs -> ok, with a note (never invents a failure)", () => {
  const root = tmpProject();
  try {
    const r = buildReport({ root, storiesDirs: [stories(root)], testsDirs: [tests(root)] });
    assert.equal(r.ok, true);
    assert.match(r.note, /nothing to check/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- CLI --------------------------------------------------------------------------------------

function runCli(root, extra = []) {
  const args = [CLI, "--root", root, "--stories", stories(root), "--tests", tests(root), ...extra];
  return spawnSync(process.execPath, args, { windowsHide: true, encoding: "utf8" });
}

test("CLI: an uncovered AC exits 1 and names it; full coverage exits 0", () => {
  const root = tmpProject();
  try {
    writeFileSync(join(root, "docs/stories/1-2-player-health.md"), STORY_4AC);
    const partial = [
      "func test_clamp() -> void: # AC: 1-2-player-health/1",
      "func test_signal() -> void: # AC: 1-2-player-health/2",
      "func test_death() -> void: # AC: 1-2-player-health/4",
    ].join("\n");
    writeFileSync(join(root, "tests/test_health.gd"), partial);

    const bad = runCli(root);
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stdout, /AC 3: Health never drops below zero/);
    assert.match(bad.stdout, /\[X\] 1-2-player-health/);

    const json = JSON.parse(runCli(root, ["--json"]).stdout);
    assert.equal(json.advisory, true);
    assert.deepEqual(json.results[0].uncovered, [3]);

    writeFileSync(
      join(root, "tests/test_health.gd"),
      `${partial}\nfunc test_floor() -> void: # AC: 1-2-player-health/3`,
    );
    const good = runCli(root);
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, /\[V\] 1-2-player-health — 4\/4 AC covered/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI: a missing stories dir is not a failure (fail-open, exit 0)", () => {
  const root = tmpProject();
  try {
    const r = spawnSync(process.execPath, [CLI, "--root", root, "--stories", join(root, "nope")], {
      windowsHide: true,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
