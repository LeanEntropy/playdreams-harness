import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inRange,
  parseDay,
  parseRange,
  rangeLabel,
  rangeQuery,
  scopeReport,
} from "./telemetry-range.mjs";

test("parseDay accepts real UTC calendar days only", () => {
  assert.equal(parseDay("2026-02-28", "--from"), "2026-02-28");
  assert.equal(parseDay("2028-02-29", "--from"), "2028-02-29");
  for (const bad of [
    "2026-02-30",
    "2026-13-01",
    "2026-1-01",
    "26-01-01",
    "yesterday",
    "",
    undefined,
  ])
    assert.throws(() => parseDay(bad, "--to"), /--to must be a real date YYYY-MM-DD/);
});

test("parseRange: either bound optional; missing value, bad day and from > to all throw", () => {
  assert.deepEqual(parseRange(["--central"]), { from: "", to: "" });
  assert.deepEqual(parseRange(["--from", "2026-11-01"]), { from: "2026-11-01", to: "" });
  assert.deepEqual(parseRange(["--to", "2026-12-09", "--central"]), { from: "", to: "2026-12-09" });
  assert.throws(() => parseRange(["--from"]), /--from must be/);
  assert.throws(() => parseRange(["--from", "--central"]), /--from must be/);
  assert.throws(
    () => parseRange(["--from", "2026-12-10", "--to", "2026-12-09"]),
    /--from .* is after --to/,
  );
});

test("inRange is inclusive at both ends and compares UTC days", () => {
  const r = { from: "2026-11-01", to: "2026-11-30" };
  assert.ok(inRange("2026-11-01T00:00:00.000Z", r));
  assert.ok(inRange("2026-11-30T23:59:59.999Z", r));
  assert.ok(!inRange("2026-10-31T23:59:59.999Z", r));
  assert.ok(!inRange("2026-12-01T00:00:00.000Z", r));
  assert.ok(!inRange(null, r));
  assert.ok(inRange(null, { from: "", to: "" }));
});

test("rangeLabel and rangeQuery", () => {
  assert.equal(rangeLabel({ from: "", to: "" }), "range: all time (UTC)");
  assert.equal(
    rangeLabel({ from: "2026-11-01", to: "" }),
    "range: 2026-11-01 .. latest (UTC, inclusive)",
  );
  assert.equal(
    rangeLabel({ from: "", to: "2026-12-09" }),
    "range: earliest .. 2026-12-09 (UTC, inclusive)",
  );
  assert.equal(rangeQuery({ from: "", to: "" }), "");
  assert.equal(
    rangeQuery({ from: "2026-11-01", to: "2026-12-09" }),
    "?from=2026-11-01&to=2026-12-09",
  );
});

const ev = (ts, extra = {}) => ({
  project: "alpha",
  version: "1.199.0",
  ts,
  kind: "mcp",
  engine: "godot",
  genre: "puzzle",
  n: 1,
  server: "s",
  tool: "t",
  class: "game",
  ok: 1,
  ...extra,
});
const oldWorker = () => ({
  byKind: [{ kind: "mcp", engine: "godot", genre: "puzzle", n: 99 }],
  agentCost: [{ role: "x", runs: 1 }],
  skills: [{ name: "s", n: 1 }],
  routes: [{ point: "p", n: 1 }],
  replay: { n: 3 },
  rawEvents: [
    ev("2026-10-31T10:00:00.000Z"),
    ev("2026-11-02T10:00:00.000Z", { ok: 0, match: "none", n: 2 }),
    ev("2026-11-03T10:00:00.000Z", { kind: "hookgate", server: null, gate: "g", action: "block" }),
    ev("2026-11-03T11:00:00.000Z", { kind: "agent", server: null, agent: "jen", reasonCode: "r1" }),
  ],
  rawAux: [
    {
      project: "alpha",
      source: "cost",
      ts: "2026-11-04T00:00:00.000Z",
      engine: "godot",
      genre: "puzzle",
      provider: "p",
      failReason: "nsfw",
    },
    {
      project: "alpha",
      source: "run",
      ts: "2026-11-04T00:00:00.000Z",
      engine: "godot",
      stage: "build",
    },
    { project: "alpha", source: "reply", ts: "2026-10-01T00:00:00.000Z", verdict: "yes" },
  ],
  insightRows: [
    { project: "alpha", ts: "2026-11-05T00:00:00.000Z", category: "friction" },
    { project: "alpha", ts: "2026-09-05T00:00:00.000Z", category: "gap" },
  ],
  attemptRows: [{ ts: "2026-11-06T00:00:00.000Z" }, { ts: "2026-08-01T00:00:00.000Z" }],
  outdated: [
    { project: "a", lastSeen: "2026-11-02T00:00:00.000Z" },
    { project: "b", lastSeen: "2026-01-01T00:00:00.000Z" },
  ],
  reportingOff: [{ project: "c", off_since: "2026-01-01T00:00:00.000Z" }],
});

test("scopeReport: a server-ranged payload (it echoes `range`) passes through untouched", () => {
  const p = { range: { from: "2026-11-01", to: "" }, byKind: [{ n: 1 }], outdated: [] };
  const out = scopeReport(p, { from: "2026-11-01", to: "" });
  assert.equal(out.rangeSource, "server");
  assert.deepEqual(out.byKind, [{ n: 1 }]);
});

test("scopeReport: no range leaves an old Worker's payload as it is", () => {
  const out = scopeReport(oldWorker(), { from: "", to: "" });
  assert.equal(out.rangeSource, "none");
  assert.equal(out.byKind[0].n, 99);
});

test("scopeReport: an old Worker's payload is re-aggregated from its raw rows for the range", () => {
  const out = scopeReport(oldWorker(), { from: "2026-11-01", to: "2026-11-30" });
  assert.equal(out.rangeSource, "client");
  assert.deepEqual(out.byKind, [
    { kind: "mcp", engine: "godot", genre: "puzzle", n: 2 },
    { kind: "agent", engine: "godot", genre: "puzzle", n: 1 },
    { kind: "hookgate", engine: "godot", genre: "puzzle", n: 1 },
  ]);
  assert.deepEqual(out.mcp, [{ engine: "godot", server: "s", class: "game", calls: 2, err: 2 }]);
  assert.deepEqual(out.gaps, [{ server: "s", tool: "t", match: "none", n: 2 }]);
  assert.deepEqual(out.hookgate, [{ gate: "g", n: 1 }]);
  assert.deepEqual(out.agents, [{ agent: "jen", reason: "r1", n: 1 }]);
  assert.deepEqual(out.art, [{ genre: "puzzle", provider: "p", reason: "nsfw", n: 1 }]);
  assert.deepEqual(out.usage, [{ engine: "godot", stage: "build", n: 1 }]);
  assert.deepEqual(out.companion, []);
  assert.deepEqual(out.insights, [{ category: "friction", n: 1 }]);
  assert.equal(out.insightRows.length, 1);
  assert.deepEqual(out.byDay, [
    { day: "2026-11-02", n: 2 },
    { day: "2026-11-03", n: 2 },
  ]);
  assert.deepEqual(out.byProject, [
    { project: "alpha", n: 4, active_days: 2, last_seen: "2026-11-03T11:00:00.000Z" },
  ]);
  assert.deepEqual(out.byVersion, [{ version: "1.199.0", n: 4 }]);
  assert.equal(out.attemptRows.length, 1);
  assert.deepEqual([out.agentCost, out.skills, out.routes, out.replay], [[], [], [], null]);
  assert.match(
    out.rangeNotes.join("\n"),
    /per-agent token cost, skill runs, routing misses and memory replay/,
  );
  assert.deepEqual(
    out.outdated.map((x) => x.project),
    ["a"],
    "state lists keep only rows seen in range",
  );
  assert.deepEqual(out.reportingOff, []);
});

test("scopeReport: a capped raw table makes the client-side range a warning", () => {
  const out = scopeReport(
    { ...oldWorker(), rawCapped: true, rawRowsCap: 4 },
    { from: "2026-11-01", to: "" },
  );
  assert.match(out.rangeNotes.join("\n"), /capped at the newest 4/);
});
