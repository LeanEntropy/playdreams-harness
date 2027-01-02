import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { extractTask, listTasks } from "./plan-extract.mjs";
import { EXIT } from "./verdict.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "plan-extract.mjs");

// Line 1-based numbering is load-bearing: the fixture's Task 2 is lines 18-29 (heading through the
// blank line before Task 3). The fenced `## not a heading` must NOT end the task.
const LINES = [
  "# Fixture Plan", // 1
  "", // 2
  "> Execute using /execute-plan", // 3
  "", // 4
  "## Global Constraints", // 5
  "", // 6
  "- Node ESM, zero dependencies.", // 7
  "- 300-line cap per file.", // 8
  "", // 9
  "## Decisions", // 10
  "", // 11
  "- none", // 12
  "", // 13
  "### Task 1: First", // 14
  "", // 15
  "Do the first thing.", // 16
  "", // 17
  "### Task 2: Second", // 18
  "", // 19
  "Do the second thing.  ", // 20 (trailing spaces kept)
  "", // 21
  "```bash", // 22
  "## not a heading", // 23
  "node x.mjs", // 24
  "```", // 25
  "", // 26
  "#### Step 2.1: a sub-step stays inside the task", // 27
  "", // 28
  "", // 29
  "### Task 3: Third", // 30
  "", // 31
  "Last.", // 32
];

function fixture(eol) {
  const dir = makeTempDir("plan-extract-");
  const file = path.join(dir, "plan.md");
  writeFileSync(file, `${LINES.join(eol)}${eol}`, "utf8");
  return file;
}

for (const [name, eol] of [
  ["LF", "\n"],
  ["CRLF", "\r\n"],
]) {
  test(`task 2 extracts byte-identical to its source lines (${name})`, () => {
    const file = fixture(eol);
    const src = readFileSync(file, "utf8");
    const r = extractTask(src, "2");
    assert.equal(r.ok, true);
    assert.deepEqual([r.task.start, r.task.end], [18, 29]);
    const expected = `${LINES.slice(17, 29).join(eol)}${eol}`;
    assert.equal(r.task.text, expected);
    assert.deepEqual([r.constraints.start, r.constraints.end], [5, 9]);
    assert.equal(r.constraints.text, `${LINES.slice(4, 9).join(eol)}${eol}`);
  });

  test(`CLI prints the constraints header and the exact task bytes (${name})`, () => {
    const file = fixture(eol);
    const out = execFileSync(process.execPath, [SCRIPT, file, "--task", "2"], {
      windowsHide: true,
      encoding: "utf8",
      env: spawnEnvForTests(),
    });
    const src = readFileSync(file, "utf8");
    const srcLines = src.match(/[^\n]*\n|[^\n]+$/g);
    const taskBytes = srcLines.slice(17, 29).join("");
    const constraintBytes = srcLines.slice(4, 9).join("");
    const cIdx = out.indexOf("GLOBAL CONSTRAINTS");
    const tIdx = out.indexOf("TASK 2");
    assert.ok(cIdx !== -1 && tIdx > cIdx, "constraints header precedes the task");
    assert.match(out, /lines 5-9/);
    assert.match(out, /lines 18-29/);
    assert.ok(out.includes(constraintBytes), "constraint bytes verbatim");
    assert.ok(out.endsWith(taskBytes), "task bytes verbatim, line endings kept");
  });
}

test("the last task runs to end of file; a file with no trailing newline stays so", () => {
  const src = LINES.join("\n");
  const r = extractTask(src, "3");
  assert.deepEqual([r.task.start, r.task.end], [30, 32]);
  assert.equal(r.task.text, LINES.slice(29).join("\n"));
});

test("a ~~~ line inside a ``` fence does not close it; a fake Task heading in the fence is ignored", () => {
  const src = [
    "# P",
    "",
    "### Task 1: Real",
    "",
    "```md",
    "~~~",
    "### Task 2: fake, inside the fence",
    "~~~",
    "``",
    "```",
    "",
    "````",
    "```",
    "### Task 3: also fake — a shorter fence does not close a longer one",
    "````",
    "",
    "### Task 4: Next",
    "",
  ].join("\n");
  assert.deepEqual(
    listTasks(src).map((t) => t.id),
    ["1", "4"],
  );
  const r = extractTask(src, "1");
  assert.match(r.task.text, /fake, inside the fence/);
  assert.match(r.task.text, /also fake/);
  assert.doesNotMatch(r.task.text, /Task 4/);
});

test("dotted task ids and a plan with no constraints section", () => {
  const src = "# P\n\n### Task 1.2: Dotted\n\nbody\n\n### Task 1.10: Other\n";
  const r = extractTask(src, "1.2");
  assert.equal(r.task.text, "### Task 1.2: Dotted\n\nbody\n\n");
  assert.equal(r.constraints, null);
  assert.deepEqual(
    listTasks(src).map((t) => t.id),
    ["1.2", "1.10"],
  );
});

test("unknown task number fails with the available ids, exit EXIT.fail", () => {
  const file = fixture("\n");
  const r = spawnSync(process.execPath, [SCRIPT, file, "--task", "9"], {
    windowsHide: true,
    encoding: "utf8",
    env: spawnEnvForTests(),
  });
  assert.equal(r.status, EXIT.fail);
  assert.match(r.stderr, /task 9 not found/i);
  assert.match(r.stderr, /1, 2, 3/);
  assert.equal(r.stdout, "");
});

test("missing plan file exits EXIT.absent; bad flags and no --task exit EXIT.fail; --help exits 0", () => {
  const run = (args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], {
      windowsHide: true,
      encoding: "utf8",
      env: spawnEnvForTests(),
    });
  const missing = path.join(makeTempDir("plan-extract-"), "nope.md");
  assert.equal(run([missing, "--task", "1"]).status, EXIT.absent);
  assert.equal(run([fixture("\n"), "--bogus"]).status, EXIT.fail);
  assert.equal(run([fixture("\n")]).status, EXIT.fail);
  const help = run(["--help"]);
  assert.equal(help.status, EXIT.pass);
  assert.match(help.stdout, /usage/i);
});
