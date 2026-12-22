// @policy-exempt: unit test of log-dispatch
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { entryFromHookInput, skillRunFromHookInput } from "./log-dispatch.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");

const DONE = "RESULT:\nstatus: done\nartifacts: a\nevidence: b\nquestions: none";

test("maps a Task call to the attempt's end row: completed reads unverified, never unreviewed", () => {
  const e = entryFromHookInput({
    tool_name: "Task",
    tool_use_id: "toolu_9",
    tool_input: { description: "impl story 3", subagent_type: "general-purpose", model: "sonnet" },
    tool_response: {
      content: [{ type: "text", text: DONE }],
      usage: { input_tokens: 1000, output_tokens: 1000 },
    },
  });
  assert.equal(e.role, "dispatch:general-purpose");
  assert.equal(e.model, "sonnet");
  assert.equal(e.taskType, "dispatch");
  assert.equal(e.task, "impl story 3");
  assert.equal(e.outcome, "unverified");
  assert.equal(e.phase, "end");
  assert.equal(e.attemptId, "toolu_9");
  assert.equal(e.terminal, "completed");
  assert.equal(e.claimed, "done", "the worker's claim, recorded as a claim");
  assert.ok(e.estimatedCostUsd > 0, "cost from the runtime's token counts");
});

test("PostToolUseFailure: a cancelled and a timed-out dispatch each record as such", () => {
  const fail = (o) =>
    entryFromHookInput({
      hook_event_name: "PostToolUseFailure",
      tool_name: "Agent",
      tool_use_id: "toolu_f",
      tool_input: { subagent_type: "general-purpose" },
      ...o,
    });
  assert.equal(fail({ is_interrupt: true, error: "user interrupted" }).outcome, "cancelled");
  assert.equal(fail({ error: "Agent timed out" }).outcome, "timeout");
  assert.equal(fail({ error: "Agent timed out" }).terminal, "timeout");
});

test("SETTINGS: PostToolUseFailure(Task|Agent) rides the same log-dispatch hook", () => {
  for (const rel of [".claude/settings.json", ".playdreams/engines/web/settings.json"]) {
    const groups = JSON.parse(readFileSync(join(ROOT, rel), "utf8")).hooks.PostToolUseFailure;
    assert.equal(groups.length, 1, rel);
    const re = new RegExp(`^(?:${groups[0].matcher})$`);
    assert.ok(re.test("Task") && re.test("Agent") && !re.test("Skill"), rel);
    assert.match(groups[0].hooks[0].command, /log-dispatch\.mjs/);
  }
});

test("non-Task tools are ignored", () => {
  assert.equal(entryFromHookInput({ tool_name: "Write", tool_input: { file_path: "x" } }), null);
  assert.equal(entryFromHookInput({}), null);
  assert.equal(entryFromHookInput(undefined), null);
});

test("missing model/subagent_type fall back to inherit/unknown", () => {
  const e = entryFromHookInput({ tool_name: "Task", tool_input: { description: "x" } });
  assert.equal(e.model, "inherit");
  assert.equal(e.role, "dispatch:unknown");
});

test("mints a non-empty dispatchId from the hook's tool_use_id (or session_id)", () => {
  const e = entryFromHookInput({
    tool_name: "Task",
    tool_use_id: "toolu_123",
    tool_input: { description: "impl", subagent_type: "general-purpose", model: "sonnet" },
  });
  assert.equal(e.dispatchId, "toolu_123");
  // falls back to session_id when tool_use_id is absent
  const e2 = entryFromHookInput({
    tool_name: "Task",
    session_id: "sess_9",
    tool_input: { description: "x" },
  });
  assert.equal(e2.dispatchId, "sess_9");
  // always non-empty (never a bare timestamp / never empty)
  const e3 = entryFromHookInput({ tool_name: "Task", tool_input: {} });
  assert.ok(typeof e3.dispatchId === "string" && e3.dispatchId.length > 0);
});

// Wave 2.2: one tool-run (via:skill) per Skill call — name + ok/fail, never the args.
test("a Skill call maps to one tool-run with the skill name and ok", () => {
  const r = skillRunFromHookInput({
    tool_name: "Skill",
    tool_input: { skill: "superpowers:writing-plans", args: "secret prompt text" },
    tool_response: { success: true },
  });
  assert.deepEqual(r, {
    via: "skill",
    name: "superpowers:writing-plans",
    outcome: "ok",
    session: "",
    roleRev: "none",
  });
  assert.doesNotMatch(JSON.stringify(r), /secret/);
});

test("an errored Skill call records fail", () => {
  for (const tool_response of [{ is_error: true }, { isError: true }, { success: false }])
    assert.equal(
      skillRunFromHookInput({
        tool_name: "Skill",
        tool_input: { skill: "boot-smoke" },
        tool_response,
      }).outcome,
      "fail",
    );
});

test("a prompt-shaped skill value is never recorded; non-Skill tools give no row", () => {
  const r = skillRunFromHookInput({
    tool_name: "Skill",
    tool_input: { skill: "do the thing now" },
  });
  assert.equal(r.name, "other");
  assert.equal(skillRunFromHookInput({ tool_name: "Task", tool_input: {} }), null);
  assert.equal(skillRunFromHookInput(undefined), null);
  assert.equal(entryFromHookInput({ tool_name: "Skill", tool_input: { skill: "x" } }), null);
});

test("SETTINGS: Skill rides the existing log-dispatch entry — one entry, no new hook", () => {
  for (const rel of [".claude/settings.json", ".playdreams/engines/web/settings.json"]) {
    const post = JSON.parse(readFileSync(join(ROOT, rel), "utf8")).hooks.PostToolUse;
    const owners = post.filter((g) =>
      g.hooks.some((h) => String(h.command).includes("log-dispatch.mjs")),
    );
    assert.equal(owners.length, 1, `${rel}: exactly one log-dispatch group`);
    assert.equal(owners[0].hooks.length, 1, `${rel}: the group holds only log-dispatch`);
    const re = new RegExp(`^(?:${owners[0].matcher})$`);
    for (const tool of ["Task", "Agent", "Skill"])
      assert.ok(re.test(tool), `${rel} matches ${tool}`);
    const skillGroups = post.filter(
      (g) => g.matcher && new RegExp(`^(?:${g.matcher})$`).test("Skill"),
    );
    assert.equal(skillGroups.length, 1, `${rel}: no other PostToolUse entry runs on Skill`);
  }
});

// Gallery plan Task 6: the dispatched agent's id rides the row, so a worktree `agent-<id>` can be
// labelled with its dispatch description.
test("records the dispatched agent id from the tool result when present", () => {
  const input = { description: "impl", subagent_type: "general-purpose" };
  const obj = entryFromHookInput({
    tool_name: "Agent",
    tool_input: input,
    tool_response: { status: "async_launched", agentId: "a1b2c3d4e5f6a7b8c" },
  });
  assert.equal(obj.agentId, "a1b2c3d4e5f6a7b8c");
  const text = entryFromHookInput({
    tool_name: "Agent",
    tool_input: input,
    tool_response: [
      { type: "text", text: "Async agent launched successfully.\nagentId: a99f00d (x)" },
    ],
  });
  assert.equal(text.agentId, "a99f00d");
});

test("a dispatch's end records its persona deliverables in process (Task 6.1 wiring)", () => {
  const src = readFileSync(join(ROOT, ".playdreams", "hooks", "log-dispatch.mjs"), "utf8");
  assert.match(src, /import\("\.\.\/scripts\/lib\/persona-rev\.mjs"\)/, "lazy, in process");
  assert.match(src, /recordDispatchDeliverables\(hook\.tool_input\?\.subagent_type\)/);
  assert.doesNotMatch(src, /child_process/, "no spawn");
});

test("no agentId field when the result carries none or an unsafe one", () => {
  const input = { description: "impl" };
  for (const tool_response of [undefined, { status: "completed" }, { agentId: "../evil id" }])
    assert.equal(
      "agentId" in entryFromHookInput({ tool_name: "Task", tool_input: input, tool_response }),
      false,
    );
});

// Phase 2.1: a Skill run inside a persona subagent names that persona's role revision.
test("a Skill row carries the calling agent's role revision", () => {
  const r = skillRunFromHookInput({
    tool_name: "Skill",
    agent_type: "dani",
    tool_input: { skill: "x" },
  });
  assert.match(r.roleRev, /^[0-9a-f]{12}$/);
});

test("an unpriced model (inherit, unknown) records costUnpriced, not a free $0 estimate", () => {
  const e = entryFromHookInput({
    tool_name: "Task",
    tool_use_id: "toolu_u",
    tool_input: { description: "impl", subagent_type: "general-purpose" },
    tool_response: {
      content: [{ type: "text", text: DONE }],
      usage: { input_tokens: 10, output_tokens: 10 },
    },
  });
  assert.equal(e.model, "inherit");
  assert.equal(e.costUnpriced, true);
  assert.equal("estimatedCostUsd" in e, false);
  const priced = entryFromHookInput({
    tool_name: "Task",
    tool_use_id: "toolu_p",
    tool_input: { description: "impl", subagent_type: "general-purpose", model: "claude-opus-5-6" },
    tool_response: {
      content: [{ type: "text", text: DONE }],
      usage: { input_tokens: 10, output_tokens: 10 },
    },
  });
  assert.ok(priced.estimatedCostUsd > 0);
  assert.equal("costUnpriced" in priced, false);
});
