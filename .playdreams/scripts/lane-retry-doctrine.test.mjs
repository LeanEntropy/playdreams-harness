// Pins the three doctrine pointers for the design-log lanes (3.3) and the retry-driven escape hatch
// (4.4) to the code they name: drop or rename either side and this fails.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT = join(HERE, "..", "agent-extensions");
const doc = (f) => readFileSync(join(EXT, f), "utf8");

test("the scripts the pointers name exist", () => {
  for (const f of ["design-log-lanes.mjs", "dev-failures.mjs", "model-router.mjs"])
    assert.ok(existsSync(join(HERE, f)), f);
});

test("_lessons.md: the civi route writes a project-memory entry, never the log", () => {
  const row = doc("_lessons.md")
    .split("\n")
    .find((l) => l.startsWith("| `civi` |"));
  assert.ok(row, "civi route row present");
  assert.match(row, /var\/civi\/memory\.jsonl/);
  assert.doesNotMatch(row, /log\.md/);
});

test("Civi's protocol: lanes append, Civi merges automatically at start/stop", () => {
  const civi = doc("_agent-operating-model.md").split("## Civi — extended")[1].split("\n## ")[0];
  assert.match(civi, /design-log-lanes\.mjs append <lane>/);
  assert.match(civi, /--set-track\|--claim-track civi/);
  assert.match(civi, /design-log-lanes\.mjs merge/);
});

test("dispatch wrapper: retries feed the escalation; decisions go to a lane", () => {
  const w = doc("_dev-story-harness-wrapper.md");
  assert.match(w, /dev-failures\.mjs retries <feature-id>/);
  assert.match(w, /model-router\.mjs <task> --feature <feature-id>/);
  assert.match(w, /design-log-lanes\.mjs append <feature-id>/);
});
