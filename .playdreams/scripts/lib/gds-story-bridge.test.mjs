// In-flight GDS story RESUME (plan 8.3): a project that updates with a story still open gets a
// native plan /execute-plan can run, and the story + sprint-status bytes are never touched (the
// rollback half lives in gds-retire-rollback.test.mjs).
import assert from "node:assert/strict";
import nodeFs, { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "../migrations/gds-stories.mjs";
import { extractTask, listTasks } from "../plan-extract.mjs";
import {
  bridgeLegacyStories,
  findLegacyStories,
  parseSprintStatus,
  parseStory,
  planRel,
  renderBridgePlan,
} from "./gds-story-bridge.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { POST_STEPS } from "./update-post-steps.mjs";

const ART = "_bmad-output/implementation-artifacts";
const SPRINT = `# Sprint Status
# STATUS DEFINITIONS: keep me

development_status:
  epic-1: in-progress
  1-1-grid: done
  1-2-input: in-progress
  1-3-scoring: backlog
`;
const story = (title, status, tasks) => `# Story ${title}

Status: ${status}

## Story

As a player, I want input.

## Acceptance Criteria

1. A tap selects a tile.
2. A second tap swaps it.

## Tasks / Subtasks

${tasks}

## Dev Notes

- Use the InputRouter autoload.
`;
const INPUT_TASKS = `- [x] Task 1: tap detection (AC: 1)
  - [x] 1.1 hit test
- [ ] Task 2: swap on second tap (AC: 2)
  - [x] 2.1 swap animation
  - [ ] 2.2 swap commit`;

function project() {
  const root = makeTempDir("pd-gds-bridge-");
  mkdirSync(join(root, ART), { recursive: true });
  writeFileSync(join(root, ART, "sprint-status.yaml"), SPRINT);
  writeFileSync(join(root, ART, "1-1-grid.md"), story("1.1: Grid", "done", "- [x] Task 1: grid"));
  writeFileSync(join(root, ART, "1-2-input.md"), story("1.2: Input", "ready-for-dev", INPUT_TASKS));
  return root;
}

test("parsers read the sprint block and the story's tasks", () => {
  assert.equal(parseSprintStatus(SPRINT).get("1-2-input"), "in-progress");
  const s = parseStory(story("1.2: Input", "review", INPUT_TASKS));
  assert.equal(s.status, "review");
  assert.equal(s.tasks.length, 2);
  assert.deepEqual(
    s.tasks[1].subtasks.map((t) => t.done),
    [true, false],
  );
  assert.equal(parseStory("# Notes\n\nnot a story"), null);
});

test("finds only in-flight stories; sprint-status wins over the story's own Status line", () => {
  const root = project();
  try {
    const found = findLegacyStories(root);
    assert.ok(found.length > 0, "discovery found the fixture stories");
    assert.deepEqual(
      found.map((s) => [s.key, s.status]),
      [["1-2-input", "in-progress"]],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("RESUME: the bridge writes a plan /execute-plan can run, story and sprint bytes untouched", () => {
  const root = project();
  try {
    const before = ["sprint-status.yaml", "1-2-input.md"].map((f) =>
      readFileSync(join(root, ART, f), "utf8"),
    );
    const lines = run(root, { date: "2026-12-01" });
    assert.match(
      lines.join("\n"),
      /1-2-input \(in-progress\) — bridged to docs\/plans\/gds-bridge-1-2-input\.md/,
    );
    const plan = readFileSync(join(root, planRel("1-2-input")), "utf8");
    const tasks = listTasks(plan);
    assert.ok(tasks.length > 0, "the plan has tasks");
    assert.deepEqual(
      tasks.map((t) => t.id),
      ["1"],
      "only the unfinished task carries over",
    );
    const x = extractTask(plan, "1");
    assert.equal(x.ok, true);
    assert.match(x.task.text, /swap on second tap/);
    assert.match(x.task.text, /- \[ \] 2\.2 swap commit/);
    assert.match(x.constraints.text, /A second tap swaps it/, "the ACs bind the plan");
    assert.match(x.constraints.text, /Already done[\s\S]*tap detection/);
    const after = ["sprint-status.yaml", "1-2-input.md"].map((f) =>
      readFileSync(join(root, ART, f), "utf8"),
    );
    assert.deepEqual(after, before, "the story and sprint-status are never edited");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("idempotent: a second run keeps the existing plan (an edited plan is never overwritten)", () => {
  const root = project();
  try {
    bridgeLegacyStories(root, { date: "2026-12-01" });
    const p = join(root, planRel("1-2-input"));
    const edited = readFileSync(p, "utf8").replace("## Task 1:", "## Task 1: (my note)");
    writeFileSync(p, edited);
    const rows = bridgeLegacyStories(root, { date: "2026-12-02" });
    assert.deepEqual(
      rows.map((r) => [r.key, r.created, r.exists, r.valid]),
      [["1-2-input", false, true, true]],
    );
    assert.equal(readFileSync(p, "utf8"), edited, "an edited plan is never overwritten");
    writeFileSync(p, "# my edits\n");
    const [foreign] = bridgeLegacyStories(root, { date: "2026-12-03" });
    assert.equal(foreign.valid, false, "a plan without the bridge markers is not trusted");
    assert.equal(readFileSync(p, "utf8"), "# my edits\n", "...and still never overwritten");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("REVIEW #10 (reviewer's scenario): an interrupted plan write is never accepted on rerun", () => {
  const root = project();
  try {
    const p = join(root, planRel("1-2-input"));
    const failing = {
      ...nodeFs,
      writeFileSync: (f, text) => {
        nodeFs.writeFileSync(f, String(text).slice(0, 80));
        throw new Error("disk full");
      },
    };
    assert.throws(
      () => bridgeLegacyStories(root, { fs: failing, date: "2026-12-01" }),
      /disk full/,
    );
    assert.equal(nodeFs.existsSync(p), false, "atomic: no truncated plan at the final path");
    // a truncated plan left by an OLDER harness (direct write) is diagnosed, never run
    nodeFs.mkdirSync(join(root, "docs/plans"), { recursive: true });
    const full = renderBridgePlan(findLegacyStories(root)[0], "2026-12-01");
    writeFileSync(p, full.slice(0, 120));
    const [row] = bridgeLegacyStories(root, { date: "2026-12-01" });
    assert.deepEqual([row.exists, row.created, row.valid], [true, false, false]);
    assert.match(row.problem, /incomplete|no gds-bridge source marker/);
    const out = run(root, { date: "2026-12-01" }).join("\n");
    assert.match(out, /not usable[\s\S]*Move it aside[\s\S]*re-run/);
    assert.doesNotMatch(out, /run \/execute-plan/, "never told to execute an incomplete plan");
    nodeFs.rmSync(p);
    assert.equal(bridgeLegacyStories(root, { date: "2026-12-01" })[0].created, true, "recovers");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("REVIEW #11 (reviewer's scenario): two stories with the same basename get their own plans", () => {
  const root = project();
  try {
    writeFileSync(
      join(root, ART, "same.md"),
      story("A: same", "in-progress", "- [ ] Task 1: alpha"),
    );
    nodeFs.mkdirSync(join(root, "docs/stories"), { recursive: true });
    writeFileSync(
      join(root, "docs/stories/same.md"),
      story("B: same", "in-progress", "- [ ] Task 1: beta"),
    );
    const rows = bridgeLegacyStories(root, { date: "2026-12-01" }).filter((r) => r.key === "same");
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0].plan, rows[1].plan, "collision-resistant plan names");
    assert.ok(rows.every((r) => r.created && r.valid && r.collision?.length === 2));
    const texts = rows.map((r) => readFileSync(join(root, r.plan), "utf8"));
    assert.ok(texts.some((t) => /alpha/.test(t) && !/beta/.test(t)));
    assert.ok(texts.some((t) => /beta/.test(t) && !/alpha/.test(t)));
    // another story's plan at the plain name never counts as covering this story
    writeFileSync(join(root, planRel("1-2-input")), texts[0]);
    const [input] = bridgeLegacyStories(root, { date: "2026-12-01" }).filter(
      (r) => r.key === "1-2-input",
    );
    assert.equal(input.valid, false);
    assert.match(input.problem, /written for another story/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--check writes nothing and names the fix; a review story with every task ticked still bridges", () => {
  const root = project();
  try {
    writeFileSync(
      join(root, ART, "sprint-status.yaml"),
      SPRINT.replace("1-2-input: in-progress", "1-2-input: review"),
    );
    writeFileSync(
      join(root, ART, "1-2-input.md"),
      story("1.2: Input", "review", "- [x] Task 1: all"),
    );
    const check = run(root, { check: true });
    assert.match(
      check.join("\n"),
      /no plan yet: node \.playdreams\/scripts\/migrations\/gds-stories\.mjs/,
    );
    assert.throws(() => readFileSync(join(root, planRel("1-2-input"))), /ENOENT/);
    run(root, { date: "2026-12-01" });
    assert.match(readFileSync(join(root, planRel("1-2-input")), "utf8"), /## Task 1: Re-verify/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a project with no GDS stories gets no output and no plan dir", () => {
  const root = makeTempDir("pd-gds-none-");
  try {
    assert.deepEqual(run(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the update runs the bridge as a post-step", () => {
  assert.ok(POST_STEPS.some((s) => s[0].endsWith("migrations/gds-stories.mjs")));
});
