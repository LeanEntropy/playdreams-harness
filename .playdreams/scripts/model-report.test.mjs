import assert from "node:assert/strict";
import { test } from "node:test";
import {
  costByStage,
  escalationSlice,
  matrix,
  renderEscalationTable,
  renderTable,
} from "./model-report.mjs";

test("costByStage sums estimatedCostUsd and averages reworkCount per stage", () => {
  const rows = [
    { stage: "4-impl", estimatedCostUsd: 0.1, reworkCount: 1, outcome: "pass" },
    { stage: "4-impl", estimatedCostUsd: 0.05, reworkCount: 3, outcome: "fail" },
    { stage: "2-gdd", estimatedCostUsd: 0.2, outcome: "pass" }, // no reworkCount → treated as 0
    { model: "haiku", outcome: "unreviewed" }, // no stage → grouped under "(unstaged)", no cost
  ];
  const c = costByStage(rows);
  assert.ok(Math.abs(c["4-impl"].costUsd - 0.15) < 1e-9);
  assert.equal(c["4-impl"].count, 2);
  assert.equal(c["4-impl"].avgRework, 2); // (1+3)/2
  assert.ok(Math.abs(c["2-gdd"].costUsd - 0.2) < 1e-9);
  assert.equal(c["2-gdd"].avgRework, 0);
  assert.ok("(unstaged)" in c);
});

test("matrix groups by model x taskType with pass rate", () => {
  const rows = [
    { model: "sonnet", taskType: "implement", outcome: "pass" },
    { model: "sonnet", taskType: "implement", outcome: "fail" },
    { model: "opus", taskType: "gdd", outcome: "pass" },
  ];
  const m = matrix(rows);
  assert.equal(m["sonnet|implement"].passRate, 0.5);
  assert.equal(m["opus|gdd"].passRate, 1);
});

test("renderTable returns a non-empty string with headers", () => {
  const out = renderTable([{ model: "haiku", taskType: "validation", outcome: "pass" }]);
  assert.match(out, /model/i);
  assert.match(out, /passRate|pass/i);
});

test("escalationSlice counts blocked/escalated per model|taskType with a rate (B8)", () => {
  const rows = [
    { model: "sonnet", taskType: "review", outcome: "pass" },
    { model: "sonnet", taskType: "review", outcome: "fail", blocked: true },
    { model: "sonnet", taskType: "review", outcome: "pass", escalated: true },
    { model: "opus", taskType: "implement", outcome: "pass" },
  ];
  const s = escalationSlice(rows);
  assert.deepEqual(s["sonnet|review"], { total: 3, blocked: 1, escalated: 1, rate: 2 / 3 });
  assert.deepEqual(s["opus|implement"], { total: 1, blocked: 0, escalated: 0, rate: 0 });
  assert.match(renderEscalationTable(rows), /sonnet\s+review\s+3\s+1\s+1\s+0\.67/);
});

// Phase 2.1: a report splits rows by the release that produced them.
test("--since-version / --until-version window the rows by harnessVersion", async () => {
  const { inVersionRange } = await import("./lib/row-stamp.mjs");
  const { versionWindow } = await import("./model-report.mjs");
  const rows = [
    { model: "opus", taskType: "x", outcome: "pass" }, // pre-stamping
    { model: "opus", taskType: "x", outcome: "pass", harnessVersion: "1.192.3" },
    { model: "opus", taskType: "x", outcome: "fail", harnessVersion: "1.193.0" },
    { model: "opus", taskType: "x", outcome: "pass", harnessVersion: "1.193.4" },
  ];
  const after = versionWindow(["--report", "--since-version", "1.193.0"]);
  const before = versionWindow(["--report", "--until-version", "1.193.0"]);
  assert.deepEqual(after, { since: "1.193.0", until: undefined });
  assert.equal(rows.filter((r) => inVersionRange(r, after)).length, 2);
  assert.equal(rows.filter((r) => inVersionRange(r, before)).length, 2);
});

// Phase 2.3: the attempt view shows verified completions and the cost per verified outcome.
test("renderAttempts: verified completions, cancelled and timed-out attempts, cost per verified", async () => {
  const { renderAttempts, outcomeRows } = await import("./model-report.mjs");
  const rows = [
    { phase: "start", attemptId: "A", model: "opus" },
    { phase: "end", attemptId: "A", terminal: "completed", claimed: "done", estimatedCostUsd: 2 },
    { phase: "verdict", attemptId: "A", outcome: "pass", verdictBy: "orchestrator", artifact: "x" },
    { phase: "start", attemptId: "C" },
    { phase: "end", attemptId: "C", terminal: "cancelled" },
    { phase: "start", attemptId: "T" },
    { phase: "end", attemptId: "T", terminal: "timeout", estimatedCostUsd: 1 },
  ];
  const out = renderAttempts(rows);
  assert.match(out, /verified-pass\s+1/);
  assert.match(out, /cancelled\s+1/);
  assert.match(out, /timeout\s+1/);
  assert.match(out, /verified completions: 1 of 3 attempts/);
  assert.match(out, /\$3\.0000 per verified outcome/, "all attempts' cost over 1 verified");
  assert.equal(outcomeRows(rows).length, 4, "start rows are bookkeeping, not outcomes");
});

// Phase 2.4: the skill counts include a GDS workflow loaded by file.
test("renderSkills counts Skill-tool runs and file loads together", async () => {
  const { renderSkills, skillCounts } = await import("./model-report.mjs");
  const ev = [
    { kind: "tool-run", via: "skill", name: "gds-investigate", outcome: "ok", loadedBy: "file" },
    { kind: "tool-run", via: "skill", name: "gds-investigate", outcome: "ok" },
    { kind: "tool-run", via: "skill", name: "validate", outcome: "fail" },
    { kind: "tool-run", via: "script", name: "run-log", outcome: "ok" },
    { kind: "mcp", server: "x" },
  ];
  assert.deepEqual(skillCounts(ev), {
    "gds-investigate": { total: 2, tool: 1, file: 1, fail: 0 },
    validate: { total: 1, tool: 1, file: 0, fail: 1 },
  });
  assert.match(renderSkills(ev), /gds-investigate\s+2\s+1\s+1\s+0/);
});
