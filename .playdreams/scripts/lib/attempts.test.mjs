// @policy-exempt: unit test of lib/attempts.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attemptSummary,
  claimOf,
  endFields,
  foldAttempts,
  startEntry,
  stopEntry,
  terminalOf,
  verdictEntry,
} from "./attempts.mjs";

const RESULT = (status) =>
  `work done\nRESULT:\nstatus: ${status}\nartifacts: a.mjs\nevidence: test.log\nquestions: none`;
const task = { subagent_type: "general-purpose", model: "opus", description: "impl" };

test("terminal state: completed, launched, no-result from PostToolUse; cancel/timeout/error from failure", () => {
  assert.equal(
    terminalOf({ tool_response: { content: [{ type: "text", text: "hi" }] } }),
    "completed",
  );
  assert.equal(
    terminalOf({ tool_response: { status: "async_launched", agentId: "a1" } }),
    "launched",
  );
  assert.equal(terminalOf({ tool_response: { content: [] } }), "no-result");
  assert.equal(terminalOf({ tool_response: null }), "no-result");
  const fail = (o) => terminalOf({ hook_event_name: "PostToolUseFailure", ...o });
  assert.equal(fail({ is_interrupt: true, error: "interrupted" }), "cancelled");
  assert.equal(fail({ error: "Agent timed out after 600s" }), "timeout");
  assert.equal(fail({ error: "Request timeout" }), "timeout");
  assert.equal(fail({ error: "boom" }), "error");
});

test("the claim is the RESULT block status, never a verdict", () => {
  assert.equal(claimOf(RESULT("done")), "done");
  assert.equal(claimOf(RESULT("blocked")), "blocked");
  assert.equal(claimOf("no block here"), "none");
  const e = endFields({
    tool_use_id: "toolu_1",
    tool_response: {
      content: [{ type: "text", text: RESULT("done") }],
      usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 20 },
      totalDurationMs: 1234,
    },
  });
  assert.deepEqual(e, {
    phase: "end",
    attemptId: "toolu_1",
    terminal: "completed",
    outcome: "unverified",
    claimed: "done",
    inputTokens: 150,
    outputTokens: 20,
    durationMs: 1234,
  });
});

test("start and stop rows; a bad id records nothing", () => {
  const s = startEntry({ tool_use_id: "toolu_1", tool_input: task });
  assert.equal(s.phase, "start");
  assert.equal(s.outcome, "started");
  assert.equal(s.attemptId, "toolu_1");
  assert.equal(startEntry({ tool_input: task }), null);
  const st = stopEntry({ attemptId: "toolu_1", agentType: "jen", block: { status: "partial" } });
  assert.equal(st.claimed, "partial");
  assert.equal(st.role, "dispatch:jen");
  assert.equal(stopEntry({ attemptId: "toolu_1", text: RESULT("done") }).claimed, "done");
  assert.equal(stopEntry({ attemptId: "../x" }), null);
});

test("a verdict needs an independent verifier and the checked artifact", () => {
  const v = verdictEntry({
    attemptId: "toolu_1",
    outcome: "pass",
    by: "review",
    artifact: "a.mjs",
  });
  assert.equal(v.phase, "verdict");
  assert.equal(v.verdictBy, "review");
  assert.throws(
    () => verdictEntry({ attemptId: "toolu_1", outcome: "pass", by: "self", artifact: "a" }),
    /claim, never a verdict/,
  );
  assert.throws(
    () => verdictEntry({ attemptId: "toolu_1", outcome: "pass", by: "review" }),
    /--artifact/,
  );
  assert.throws(
    () => verdictEntry({ attemptId: "toolu_1", outcome: "done", by: "review", artifact: "a" }),
    /--outcome/,
  );
});

test("fold: verified, unverified claim, cancelled, timed out, missing; cost per verified outcome", () => {
  const rows = [
    // A: claimed done, then an independent pass
    { phase: "start", attemptId: "A", role: "dispatch:gp", model: "opus" },
    {
      phase: "end",
      attemptId: "A",
      terminal: "completed",
      claimed: "done",
      estimatedCostUsd: 1,
      inputTokens: 900,
      outputTokens: 100,
    },
    { phase: "verdict", attemptId: "A", outcome: "pass", verdictBy: "review", artifact: "a.mjs" },
    // B: claimed done, never verified
    { phase: "start", attemptId: "B" },
    { phase: "end", attemptId: "B", terminal: "completed", claimed: "done", estimatedCostUsd: 2 },
    // C: cancelled by the user; D: timed out; E: started and never heard from
    { phase: "start", attemptId: "C" },
    { phase: "end", attemptId: "C", terminal: "cancelled" },
    { phase: "start", attemptId: "D" },
    { phase: "end", attemptId: "D", terminal: "timeout", estimatedCostUsd: 1 },
    { phase: "start", attemptId: "E" },
    // F: background — launched, then the SubagentStop claim
    { phase: "end", attemptId: "F", terminal: "launched" },
    { phase: "stop", attemptId: "F", terminal: "completed", claimed: "blocked" },
    // a legacy row with no attempt fields is ignored
    { role: "dispatch:x", outcome: "unreviewed" },
  ];
  const a = Object.fromEntries(foldAttempts(rows).map((x) => [x.attemptId, x]));
  assert.equal(a.A.status, "verified-pass");
  assert.equal(a.A.artifact, "a.mjs");
  assert.equal(a.B.status, "unverified");
  assert.equal(a.C.status, "cancelled");
  assert.equal(a.D.status, "timeout");
  assert.equal(a.E.status, "missing");
  assert.equal(a.F.status, "unverified");
  assert.equal(a.F.claimed, "blocked");
  const s = attemptSummary(Object.values(a));
  assert.equal(s.attempts, 6);
  assert.equal(s.verifiedCompletions, 1);
  assert.equal(s.claimedDoneUnverified, 1, "a claim of done without a verdict is not verified");
  assert.equal(s.costPerVerifiedUsd, 4, "every attempt's cost over the verified outcomes");
  assert.equal(s.tokensPerVerified, 1000);
});
