// The engine-scoped engineering role: a record needs a concrete engine, its memory route agrees with
// the ownership classifier.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OWNER_CLASSES, routeFor } from "./lesson-routes.mjs";
import { buildRecord } from "./lib/field-knowledge-nomination.mjs";
import { AGENTS, recordErrors } from "./lib/field-knowledge-record.mjs";
import { classifyPath } from "./ownership.mjs";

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

test("the engineering route is its project memory, which the classifier assigns to dev", () => {
  const r = routeFor("engineering");
  assert.equal(r.owner, "engineering");
  assert.equal(r.kind, "project-memory");
  assert.ok(OWNER_CLASSES.engineering.includes(classifyPath(r.destination)));
  assert.equal(classifyPath(".playdreams/var/engineering/engineering-log.md"), "dev");
});
