import assert from "node:assert/strict";
import { test } from "node:test";
import { projectRows, projectTypeOf, renderProjects } from "./telemetry-projects.mjs";

test("projectTypeOf: token-bench run ids and versioned scratch installs are told apart from field projects", () => {
  assert.equal(projectTypeOf("my-puzzle-game"), "field");
  assert.equal(projectTypeOf("20261201-075255-godot-2176b38"), "bench");
  assert.equal(projectTypeOf("proj-1.191.1-godot-downgrade"), "scratch");
});

// A new Worker: per-project slices computed server-side.
const serverPayload = () => ({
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
      project: "p-1.191.1-godot",
      n: 1,
      days: 1,
      first: "2026-11-01T00:00:00.000Z",
      last: "2026-11-01T00:00:00.000Z",
      sessions: 0,
    },
  ],
  projectDims: [
    {
      project: "alpha",
      engine: "godot",
      version: "1.199.0",
      n: 7,
      last: "2026-11-10T00:00:00.000Z",
    },
    {
      project: "alpha",
      engine: "unity",
      version: "1.200.1",
      n: 3,
      last: "2026-11-20T00:00:00.000Z",
    },
  ],
  projectAux: [
    {
      project: "alpha",
      source: "cost",
      n: 2,
      first: "2026-10-30T00:00:00.000Z",
      last: "2026-11-02T00:00:00.000Z",
    },
    {
      project: "alpha",
      source: "run",
      n: 5,
      first: "2026-11-03T00:00:00.000Z",
      last: "2026-11-04T00:00:00.000Z",
    },
  ],
  projectInsights: [
    { project: "alpha", n: 1, first: "2026-11-21T00:00:00.000Z", last: "2026-11-21T00:00:00.000Z" },
  ],
  projects: [
    {
      project_id: "id-1",
      project: "alpha",
      version: "1.200.1",
      reporting: "on",
      last_seen: "2026-11-21T00:00:00.000Z",
    },
    {
      project_id: "id-2",
      project: "alpha",
      version: "1.199.0",
      reporting: "on",
      last_seen: "2026-11-10T00:00:00.000Z",
    },
    {
      project_id: "id-3",
      project: "quiet",
      version: "1.180.0",
      reporting: "off",
      last_seen: "2026-09-01T00:00:00.000Z",
    },
  ],
});

test("projectRows folds the server slices + project_status into one row per project", () => {
  const { rows, hiddenFixtures, sessionsKnown } = projectRows(serverPayload(), {
    from: "",
    to: "",
  });
  assert.equal(hiddenFixtures, 1);
  assert.equal(sessionsKnown, true);
  const a = rows.find((r) => r.project === "alpha");
  assert.deepEqual(
    { ...a },
    {
      project: "alpha",
      type: "field",
      installs: 2,
      reporting: "on",
      engine: "godot/unity",
      version: "1.200.1",
      first: "2026-10-30T00:00:00.000Z",
      last: "2026-11-21T00:00:00.000Z",
      events: 10,
      activeDays: 3,
      sessions: 4,
      costRows: 2,
      runRows: 5,
      insights: 1,
    },
  );
  const q = rows.find((r) => r.project === "quiet");
  assert.equal(q.events, 0);
  assert.equal(q.reporting, "off");
  assert.equal(q.version, "1.180.0", "a status-only project shows its status version");
  assert.deepEqual(
    rows.map((r) => r.project),
    ["alpha", "quiet"],
    "newest last-seen first",
  );
});

test("projectRows: with a range, a status-only project shows only if it was seen in range", () => {
  const { rows } = projectRows(serverPayload(), { from: "2026-11-01", to: "" });
  assert.deepEqual(
    rows.map((r) => r.project),
    ["alpha"],
  );
});

test("projectRows falls back to the raw rows on an older Worker (sessions unknown)", () => {
  const p = {
    rawEvents: [
      { project: "beta", version: "1.190.0", ts: "2026-11-01T00:00:00.000Z", engine: "web", n: 2 },
      { project: "beta", version: "1.193.0", ts: "2026-11-03T00:00:00.000Z", engine: "web", n: 1 },
    ],
    rawAux: [{ project: "beta", source: "cost", ts: "2026-10-01T00:00:00.000Z" }],
    insightRows: [{ project: "beta", ts: "2026-11-04T00:00:00.000Z" }],
    projects: [],
  };
  const { rows, sessionsKnown } = projectRows(p, { from: "", to: "" });
  assert.equal(sessionsKnown, false);
  assert.deepEqual(
    { ...rows[0] },
    {
      project: "beta",
      type: "field",
      installs: 0,
      reporting: "-",
      engine: "web",
      version: "1.193.0",
      first: "2026-10-01T00:00:00.000Z",
      last: "2026-11-04T00:00:00.000Z",
      events: 3,
      activeDays: 2,
      sessions: null,
      costRows: 1,
      runRows: 0,
      insights: 1,
    },
  );
});

test("renderProjects prints a count line, the table and the distribution gap, terminal-safe", () => {
  const p = serverPayload();
  p.projectEvents[0].project = "alpha\u001b[31m";
  for (const r of [
    ...p.projectDims,
    ...p.projectAux,
    ...p.projectInsights,
    p.projects[0],
    p.projects[1],
  ])
    r.project = "alpha\u001b[31m";
  const out = renderProjects(p, { from: "", to: "" });
  assert.match(out, /^projects \(2 field; 1 upgrade-matrix fixture hidden\):/);
  assert.match(
    out,
    /project\s+type\s+installs\s+reporting\s+engine\s+version\s+first seen\s+last seen\s+events\s+days\s+sessions\s+cost\s+runs\s+insights/,
  );
  assert.match(out, /quiet\s+field\s+1\s+off/);
  assert.match(out, /distribution \(dev\/public\) is not sent/);
  assert.ok(!out.includes("\u001b"), "no escape byte survives");
});
