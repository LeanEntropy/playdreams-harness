import assert from "node:assert/strict";
import { test } from "node:test";
import { knowledgeRows, neverRead, renderKnowledge } from "./knowledge-report.mjs";

const ev = (o) => ({ kind: "knowledge", docKind: "doc", ok: true, session: "s1", ...o });

const EVENTS = [
  ev({ ts: "2026-09-01T00:00:00Z", event: "read", path: "docs/GDD.md" }),
  ev({ ts: "2026-09-01T01:00:00Z", event: "read", path: "docs/GDD.md", session: "s2" }),
  ev({ ts: "2026-09-01T02:00:00Z", event: "read", path: "docs/GDD.md", ok: false }),
  ev({ ts: "2026-09-02T00:00:00Z", event: "change", path: "docs/GDD.md" }),
  ev({
    ts: "2026-09-03T00:00:00Z",
    event: "read",
    path: "docs/GDD.md",
    session: "s3",
    reuseAfterChange: true,
    changedAt: "2026-09-02T00:00:00Z",
  }),
  ev({ ts: "2026-09-01T00:00:00Z", event: "read", path: ".playdreams/skills/x/SKILL.md" }),
  { kind: "mcp", ts: "2026-09-01T00:00:00Z", server: "godot", tool: "get_system_recipe" },
];

test("a FAILED read is counted as an attempt, never as a read", () => {
  const row = knowledgeRows(EVENTS).find((r) => r.path === "docs/GDD.md");
  assert.equal(row.reads, 3, "3 successful reads");
  assert.equal(row.failed, 1);
});

test("a row carries distinct sessions, the last read, and the change history", () => {
  const row = knowledgeRows(EVENTS).find((r) => r.path === "docs/GDD.md");
  assert.equal(row.sessions, 3, "s1, s2, s3");
  assert.equal(row.lastRead, "2026-09-03T00:00:00Z");
  assert.equal(row.changes, 1);
  assert.equal(row.lastChange, "2026-09-02T00:00:00Z");
});

test("reads-after-last-change is THE edit-helped signal — reads before the change do not count", () => {
  const row = knowledgeRows(EVENTS).find((r) => r.path === "docs/GDD.md");
  assert.equal(row.readsAfterChange, 1);
  const never = knowledgeRows(EVENTS).find((r) => r.path === ".playdreams/skills/x/SKILL.md");
  assert.equal(never.readsAfterChange, 0);
  assert.equal(never.lastChange, null);
});

test("rows are sorted most-read first and ignore every non-knowledge event", () => {
  const rows = knowledgeRows(EVENTS);
  assert.deepEqual(
    rows.map((r) => r.path),
    ["docs/GDD.md", ".playdreams/skills/x/SKILL.md"],
  );
});

test("the NEVER-READ list is the inventory minus everything with a successful read", () => {
  const inventory = [
    { rel: "docs/GDD.md", kind: "doc" },
    { rel: ".playdreams/skills/x/SKILL.md", kind: "skill" },
    { rel: ".playdreams/agent-extensions/_dead.md", kind: "extension" },
    { rel: "CLAUDE.md", kind: "doctrine" },
  ];
  const dead = neverRead(inventory, knowledgeRows(EVENTS));
  assert.deepEqual(
    dead.map((d) => d.rel),
    [".playdreams/agent-extensions/_dead.md", "CLAUDE.md"],
  );
});

test("a path read ONLY unsuccessfully is still never-read", () => {
  const rows = knowledgeRows([
    ev({ ts: "2026-09-01T00:00:00Z", event: "read", path: "docs/GONE.md", ok: false }),
  ]);
  assert.deepEqual(
    neverRead([{ rel: "docs/GONE.md", kind: "doc" }], rows).map((d) => d.rel),
    ["docs/GONE.md"],
  );
});

test("the render is advisory text — it names the report as advisory and never proposes a gate", () => {
  const out = renderKnowledge(EVENTS, [
    { rel: "docs/GDD.md", kind: "doc" },
    { rel: ".playdreams/agent-extensions/_dead.md", kind: "extension" },
  ]);
  assert.match(out, /ADVISORY/);
  assert.match(out, /docs\/GDD\.md/);
  assert.match(out, /never read/i);
  assert.match(out, /_dead\.md/);
});

test("an empty log renders without throwing and says so", () => {
  const out = renderKnowledge([], []);
  assert.match(out, /no data|\(none\)/i);
});
