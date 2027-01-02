// Generated labels (token-bench runs, scratch installs) fold into one Projects row per kind.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collapseGroups,
  PROJECT_GROUPS,
  projectRows,
  projectTypeOf,
  renderProjects,
} from "./telemetry-projects.mjs";

// Two bench arms and one scratch install beside a field project.
const BENCH_A = "20261201-075255-godot-2176b38";
const BENCH_B = "20261124-155250-godot-1ed33b7";
const SCRATCH = "proj-1.191.1-godot";
const generatedPayload = () => ({
  range: { from: "", to: "" },
  projectEvents: [
    {
      project: "alpha",
      n: 10,
      days: 3,
      first: "2026-11-01T00:00:00.000Z",
      last: "2026-11-20T00:00:00.000Z",
      sessions: 4,
    },
    {
      project: BENCH_A,
      n: 5,
      days: 1,
      first: "2026-12-01T07:00:00.000Z",
      last: "2026-12-01T08:00:00.000Z",
      sessions: 2,
    },
    {
      project: BENCH_B,
      n: 3,
      days: 1,
      first: "2026-11-24T15:00:00.000Z",
      last: "2026-11-24T16:00:00.000Z",
      sessions: 1,
    },
  ],
  projectDims: [
    {
      project: BENCH_A,
      engine: "godot",
      version: "1.193.6",
      n: 5,
      last: "2026-12-01T08:00:00.000Z",
    },
    { project: BENCH_B, engine: "", version: "1.192.2", n: 3, last: "2026-11-24T16:00:00.000Z" },
  ],
  projectAux: [
    {
      project: BENCH_A,
      source: "run",
      n: 4,
      first: "2026-12-01T07:00:00.000Z",
      last: "2026-12-01T08:00:00.000Z",
    },
  ],
  projectInsights: [],
  projects: [
    {
      project_id: "b1",
      project: BENCH_A,
      version: "1.193.6",
      reporting: "on",
      last_seen: "2026-12-01T08:00:00.000Z",
    },
    {
      project_id: "b2",
      project: BENCH_A,
      version: "1.193.6",
      reporting: "on",
      last_seen: "2026-12-01T08:00:00.000Z",
    },
    {
      project_id: "b3",
      project: BENCH_B,
      version: "1.192.2",
      reporting: "on",
      last_seen: "2026-11-24T16:00:00.000Z",
    },
    {
      project_id: "s1",
      project: SCRATCH,
      version: "1.191.1",
      reporting: "off",
      last_seen: "2026-11-22T00:00:00.000Z",
    },
  ],
});

test("collapseGroups folds each generated kind into one row; field rows pass through", () => {
  const { rows } = projectRows(generatedPayload(), { from: "", to: "" });
  const out = collapseGroups(rows);
  assert.deepEqual(
    out.map((r) => r.project),
    ["bench runs (2)", "scratch installs (1)", "alpha"],
    "newest last-seen first",
  );
  assert.deepEqual(
    { ...out[0] },
    {
      project: "bench runs (2)",
      type: "bench",
      installs: 3,
      reporting: "on",
      engine: "godot",
      version: "1.193.6",
      first: "2026-11-24T15:00:00.000Z",
      last: "2026-12-01T08:00:00.000Z",
      events: 8,
      activeDays: null,
      sessions: 3,
      costRows: 0,
      runRows: 4,
      insights: 0,
    },
  );
  assert.equal(out[1].reporting, "off");
  assert.equal(out[1].installs, 1);
  assert.deepEqual(
    out[2],
    rows.find((r) => r.project === "alpha"),
  );
});

test("renderProjects: generated kinds collapse by default, out of the field count; all lists them", () => {
  const range = { from: "", to: "" };
  const def = renderProjects(generatedPayload(), range);
  assert.match(
    def,
    /^projects \(1 field; 2 bench runs \+ 1 scratch installs folded into one row each, --all-projects lists them\):/,
  );
  assert.match(def, /bench runs \(2\)\s+bench\s+3\s+on\s+godot\s+1\.193\.6/);
  assert.match(def, /scratch installs \(1\)\s+scratch/);
  assert.ok(!def.includes(BENCH_A), "no individual bench label by default");
  const all = renderProjects(generatedPayload(), range, { all: true });
  assert.match(all, /^projects \(4 seen; 1 field, 2 bench, 1 scratch\):/);
  assert.match(all, new RegExp(`${BENCH_A}\\s+bench`));
  assert.match(all, /proj-1\.191\.1-godot\s+scratch/);
});

test("PROJECT_GROUPS patterns are the classifier's own (the dashboard reads them)", () => {
  for (const [g, sample] of [
    [PROJECT_GROUPS[0], BENCH_A],
    [PROJECT_GROUPS[1], SCRATCH],
  ]) {
    assert.ok(new RegExp(g.pattern).test(sample));
    assert.equal(projectTypeOf(sample), g.type);
  }
  assert.ok(!PROJECT_GROUPS.some((g) => new RegExp(g.pattern).test("my-puzzle-game")));
});
