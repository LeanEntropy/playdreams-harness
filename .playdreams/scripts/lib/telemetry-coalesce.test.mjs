import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeFromReport } from "../telemetry-dashboard.mjs";
import { planChunks, splitChunk } from "./telemetry-chunks.mjs";
import { coalesceEntries } from "./telemetry-coalesce.mjs";
import { collectEntries } from "./telemetry-streams.mjs";

const tel = (lineNo, rec) => ({
  stream: "telemetry",
  lineNo,
  rec: { ctx: { engine: "" }, ...rec },
});
const gate = (lineNo, ts, extra = {}) =>
  tel(lineNo, {
    ts,
    kind: "hookgate",
    gate: "budget-guard",
    action: "block",
    eventId: `e${lineNo}`,
    ...extra,
  });

test("identical events in a chunk fold into the first, with the latest ts, a count and the first eventId", () => {
  const out = coalesceEntries([
    gate(0, "2026-12-01T10:00:00Z", { session: "s1" }),
    tel(1, { ts: "2026-12-01T10:01:00Z", kind: "mcp", server: "x", eventId: "m" }),
    gate(2, "2026-12-01T11:00:00Z", { session: "s2" }),
    gate(3, "2026-12-01T09:00:00Z"),
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    stream: "telemetry",
    lineNo: 0,
    rec: {
      ctx: { engine: "" },
      ts: "2026-12-01T11:00:00Z",
      kind: "hookgate",
      gate: "budget-guard",
      action: "block",
      eventId: "e0",
      coalesced: 3,
    },
  });
  assert.equal(out[1].rec.coalesced, undefined, "a single event is sent as it is");
});

test("events on different days, with different fields, or timed vs untimed never fold; durations average", () => {
  const run = (lineNo, ts, durationMs, outcome = "ok") =>
    tel(lineNo, {
      ts,
      kind: "tool-run",
      via: "script",
      name: "sync",
      outcome,
      ...(durationMs === undefined ? {} : { durationMs }),
      eventId: `r${lineNo}`,
    });
  const out = coalesceEntries([
    run(0, "2026-12-01T10:00:00Z", 100),
    run(1, "2026-12-01T12:00:00Z", 300),
    run(2, "2026-12-02T10:00:00Z", 100),
    run(3, "2026-12-01T10:00:00Z", 100, "fail"),
    run(4, "2026-12-01T10:00:00Z", undefined),
  ]);
  assert.deepEqual(
    out.map((e) => [e.lineNo, e.rec.coalesced ?? 1, e.rec.durationMs]),
    [
      [0, 2, 200],
      [2, 1, 100],
      [3, 1, 100],
      [4, 1, undefined],
    ],
  );
});

test("key order never splits a group, and other streams pass through untouched and in place", () => {
  const cost = { stream: "costs", lineNo: 0, rec: { ts: "2026-12-01", provider: "p" } };
  const out = coalesceEntries([
    tel(0, { ts: "2026-12-01T01:00:00Z", kind: "agent", agent: "jen", reasonCode: "r" }),
    cost,
    { ...cost, lineNo: 1 },
    {
      stream: "telemetry",
      lineNo: 1,
      rec: {
        reasonCode: "r",
        agent: "jen",
        kind: "agent",
        ctx: { engine: "" },
        ts: "2026-12-01T02:00:00Z",
      },
    },
  ]);
  assert.deepEqual(
    out.map((e) => e.stream),
    ["telemetry", "costs", "costs"],
  );
  assert.equal(out[0].rec.coalesced, 2);
});

test("planChunks folds within each chunk and keeps the cursor advance of the raw rows; a split never skips an unsent event", () => {
  const entries = [
    gate(0, "2026-12-01T10:00:00Z"),
    tel(1, { ts: "2026-12-01T10:00:00Z", kind: "mcp", server: "x" }),
    gate(2, "2026-12-01T10:05:00Z"),
  ];
  const [ch] = planChunks(entries, { telemetry: 3 }, { telemetry: 0 });
  assert.equal(ch.entries.length, 2);
  assert.deepEqual(ch.advance, { telemetry: 3 });
  const [a, b] = splitChunk(ch);
  assert.deepEqual(
    a.advance,
    { telemetry: 1 },
    "the first half (the folded gate, from line 0) commits only past line 0",
  );
  assert.deepEqual(b.advance, { telemetry: 3 });
});

test("the dashboard expands a folded raw row back into its events", () => {
  const r = normalizeFromReport({
    rawEvents: [
      { ts: "t", kind: "hookgate", gate: "g", action: "block", n: 3 },
      { ts: "t", kind: "mcp" },
    ],
  });
  assert.equal(r.events.length, 4);
});

test("local-only kinds (knowledge doc reads) never leave the machine; the cursor still moves past them", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { makeTempDir } = await import("./test-tmp.mjs");
  const { TELEMETRY_LOG } = await import("../paths.mjs");
  const root = makeTempDir("tel-coalesce-");
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  const rows = [
    { ts: "2026-12-01T00:00:00Z", kind: "knowledge", ctx: {}, event: "read", path: "a.md" },
    { ts: "2026-12-01T00:00:01Z", kind: "mcp", ctx: {}, server: "x" },
  ];
  writeFileSync(join(root, TELEMETRY_LOG), `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  const { entries, ends } = collectEntries(root, { projectId: "pid", only: "telemetry" });
  assert.deepEqual(
    entries.map((e) => e.rec.kind),
    ["mcp"],
  );
  assert.equal(ends.telemetry, 2);
});
