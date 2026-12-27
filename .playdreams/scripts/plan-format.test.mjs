// @policy-test
// /write-plan carries its own plan format (Phase 2 package 2.8). The example in the skill is a real
// plan: plan-lint accepts it, plan-extract finds its tasks and shared sections. Neither plan skill
// calls another plugin's skill, so planning works with the plugin off.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { listTasks } from "./plan-extract.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const skill = (name) =>
  fs.readFileSync(path.join(HERE, "..", "skills", name, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");

function example() {
  const m = /<!-- plan-example -->\n(`{4,})markdown\n([\s\S]*?)\n\1\n/.exec(skill("write-plan"));
  assert.ok(m, "write-plan has no example plan");
  return m[2];
}

function run(script, ...args) {
  const plan = path.join(makeTempDir("plan-format-"), "plan.md");
  fs.writeFileSync(plan, `${example()}\n`);
  return spawnSync(process.execPath, [path.join(HERE, script), plan, ...args], {
    encoding: "utf8",
    env: spawnEnvForTests(),
    windowsHide: true,
  });
}

test("the example has every part of the format, ending with Out of scope", () => {
  const text = example();
  const h2 = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(h2, [
    "Goal",
    "Global Constraints",
    "Interface Contracts",
    "Tasks",
    "Out of scope",
  ]);
  const tasks = listTasks(text);
  assert.ok(tasks.length >= 2);
  for (const t of tasks)
    for (const part of [/^FEATURE: \S+$/m, /^\*\*Files:\*\*/m, /failing test/, /^\*\*Check:\*\*/m])
      assert.match(t.text, part, t.heading);
});

test("the example passes plan-lint", () => {
  const r = run("plan-lint.mjs");
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("plan-extract returns task 1 with the shared sections", () => {
  const r = run("plan-extract.mjs", "--task", "1");
  assert.equal(r.status, 0, r.stderr);
  for (const s of ["## Global Constraints", "## Interface Contracts", "### Task 1:", "FEATURE: "])
    assert.ok(r.stdout.includes(s), s);
  assert.ok(!r.stdout.includes("### Task 2:"));
});

test("neither plan skill calls the superpowers plugin", () => {
  for (const name of ["write-plan", "execute-plan"])
    assert.doesNotMatch(skill(name), /superpowers/i);
  assert.match(skill("execute-plan"), /Do not use another execution skill/);
});
