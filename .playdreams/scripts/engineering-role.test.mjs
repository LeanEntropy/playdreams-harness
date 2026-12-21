// The engine-scoped engineering role: a record needs a concrete engine, its log route agrees with
// the ownership classifier, and an approved lesson renders into its log with the standard preamble.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRecord } from "./lib/field-knowledge-nomination.mjs";
import { AGENTS, recordErrors } from "./lib/field-knowledge-record.mjs";
import { LOG_PREAMBLE, OWNER_CLASSES, renderInsert, routeFor } from "./lesson-routes.mjs";
import { classifyPath } from "./ownership.mjs";
import { ENGINEERING_LOG } from "./paths.mjs";

const rec = (engine) => ({
  ...buildRecord({
    agent: "engineering",
    scope: "universal",
    engine,
    kind: "method",
    claim: "Pool projectiles instead of instancing them each shot, because allocation spikes stutter.",
    evidence: [{ type: "lesson", outcome: "accepted", ref: ".playdreams/var/lessons/L-1.json", hash: "abcdef1234567890" }],
  }),
  status: "nominated",
}); // biome-ignore format: fixture

test("an engineering record with engine any fails; with godot it passes", () => {
  assert.ok(AGENTS.includes("engineering"));
  assert.ok(recordErrors(rec("any")).some((e) => /concrete engine/.test(e)));
  assert.deepEqual(recordErrors(rec("godot")), []);
});

test("the engineering route is an md-log the classifier assigns to dev", () => {
  const r = routeFor("engineering");
  assert.equal(r.destination, ENGINEERING_LOG);
  assert.equal(r.kind, "md-log");
  assert.ok(OWNER_CLASSES[r.owner].includes(classifyPath(r.destination)));
  assert.equal(classifyPath(".playdreams/var/engineering/engineering-log.md"), "dev");
});

test("an approved engineering lesson renders into engineering-log.md with the preamble", () => {
  const c = {
    id: "L-20261026-abc123",
    role: "engineering",
    event: "proposal:dispatch:toolu_1",
    lesson: "Pool projectiles instead of instancing them each shot.",
    evidence: ["proposal:dispatch:toolu_1"],
    proposedAt: "2026-10-26T10:00:00.000Z",
  };
  const { after } = renderInsert(routeFor("engineering"), c, "");
  assert.ok(
    after.startsWith(
      `# Engineering Log\n\n${LOG_PREAMBLE}\n\n## Lesson — 2026-10-26 (L-20261026-abc123)`,
    ),
  );
  assert.ok(after.includes("> Pool projectiles instead of instancing them each shot."));
});
