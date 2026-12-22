// model-directive: a sonnet/haiku/fable dispatch carries its profile's prompt directive to the
// subagent as SubagentStart context (Task 8). Opus is the concise gate's; an omitted or unknown model,
// BRIEF: none, and a sonnet/haiku ROLE: impl dispatch (the implementer brief scopes it) get none.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { briefOpen } from "../scripts/lib/implementer-brief.mjs";
import { CONCISE_DIRECTIVE, directive, PROMPT_MODELS } from "../scripts/model-router.mjs";
import { onSubagentStart, PENDING_DIR } from "./memory-replay-start.mjs";
import { decide } from "./model-directive.mjs";
import { dispatch } from "./pretool-dispatch.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const BODY = "Summarise the three research notes into one paragraph.";
const agent = (prompt, extra = {}) => ({
  tool_name: "Agent",
  session_id: "s1",
  tool_use_id: "toolu_dir1",
  tool_input: {
    subagent_type: "general-purpose",
    description: "Summarise notes",
    prompt,
    ...extra,
  },
});

test("decide: each prompt-model tier and concrete id yields its profile's directive; never blocks", () => {
  const tiers = Object.keys(PROMPT_MODELS);
  assert.ok(tiers.length > 0, "the prompt-model map is non-empty");
  for (const [tier, id] of Object.entries(PROMPT_MODELS)) {
    const want = directive(id);
    assert.ok(want, `${id} has a directive`);
    for (const model of [tier, id, ` ${tier} `]) {
      const d = decide(agent(BODY, { model }));
      assert.equal(d.block, false, model);
      assert.equal(d.subagentContext, want, model);
    }
  }
});

test("decide: nothing for opus, an omitted/unknown model, BRIEF: none, or a non-dispatch tool", () => {
  for (const model of ["opus", "claude-opus-5-5", "inherit", "gpt-5.6-terra", "", undefined])
    assert.deepEqual(decide(agent(BODY, { model })), { block: false }, String(model));
  assert.deepEqual(decide(agent(`BRIEF: none\n${BODY}`, { model: "sonnet" })), { block: false });
  assert.deepEqual(decide({ tool_name: "Read", tool_input: { model: "sonnet" } }), {
    block: false,
  });
  const { session_id: _sid, ...noSession } = agent(BODY, { model: "sonnet" });
  assert.deepEqual(decide(noSession), { block: false }, "no session_id: nothing to queue on");
});

test("decide: sonnet/haiku with ROLE: impl get nothing (the brief scopes it); fable still gets its directive", () => {
  const impl = `ROLE: impl\n${BODY}`;
  for (const model of ["sonnet", "haiku", "claude-sonnet-5-5"])
    assert.deepEqual(decide(agent(impl, { model })), { block: false }, model);
  assert.equal(decide(agent(impl, { model: "fable" })).subagentContext, directive("fable-5.2"));
  // Mid-sentence or fenced, ROLE: impl declares nothing.
  const fenced = `\`\`\`\nROLE: impl\n\`\`\`\n${BODY}`;
  assert.equal(decide(agent(fenced, { model: "sonnet" })).subagentContext, directive("sonnet-5.5"));
});

test("decide: a prompt that already carries the directive gets nothing more; a router without the API disables it", () => {
  const pasted = `${BODY}\n\n${directive("haiku-5.5")}`;
  assert.deepEqual(decide(agent(pasted, { model: "haiku" })), { block: false });
  assert.deepEqual(decide(agent(BODY, { model: "sonnet" }), null), { block: false });
});

test("dispatched context: through dispatch-tool-checks, a Task with model sonnet, haiku or fable carries its profile's directive as subagent context; opus, an omitted model and BRIEF: none carry none from this core; sonnet with ROLE: impl carries the implementer brief and not the directive", () => {
  const sid = `mdir-${process.pid}-${Date.now()}`;
  const all = Object.values(PROMPT_MODELS).map((id) => directive(id));
  assert.ok(all.length > 0 && all.every(Boolean), "every prompt model has a directive");
  const run = (prompt, model) => {
    const extra = model === undefined ? {} : { model };
    const r = dispatch({
      ...agent(prompt, extra),
      session_id: sid,
      tool_use_id: `toolu_${Math.random().toString(36).slice(2, 10)}`,
    });
    assert.equal(r.block, false, `${model}: ${r.reason ?? ""}`);
    assert.equal(r.updatedInput, undefined);
    return (
      onSubagentStart({ session_id: sid, agent_type: "general-purpose" }, { root: REPO })
        .additionalContext ?? ""
    );
  };
  const carriesNone = (ctx, label) => {
    for (const d of all) assert.ok(!ctx.includes(d), `${label}: no profile directive`);
  };
  for (const [tier, id] of Object.entries(PROMPT_MODELS))
    assert.ok(run(BODY, tier).includes(directive(id)), `${tier} carries its directive`);
  carriesNone(run(`${CONCISE_DIRECTIVE}\n\n${BODY}`, "opus"), "opus");
  carriesNone(run(BODY, undefined), "omitted model");
  carriesNone(run(`BRIEF: none\n${BODY}`, "sonnet"), "BRIEF: none");
  const impl = run(`ROLE: impl\n${BODY}`, "sonnet");
  assert.ok(impl.includes(briefOpen("implementer")), "ROLE: impl carries the implementer brief");
  carriesNone(impl, "sonnet ROLE: impl");
  assert.equal(existsSync(join(REPO, PENDING_DIR, sid)), false, "nothing left behind");
});

test("decide: a new sonnet/haiku/fable version gets its family directive, exactly like 5.5; a new opus gets none", () => {
  for (const [neu, old] of [
    ["claude-sonnet-5-6", "claude-sonnet-5-5"],
    ["claude-haiku-5-6", "claude-haiku-5-5"],
    ["claude-fable-5-3", "claude-fable-5-2"],
    ["claude-sonnet-6-0", "sonnet-5.5"],
  ]) {
    const d = decide(agent(BODY, { model: neu }));
    assert.equal(d.block, false, neu);
    assert.ok(d.subagentContext, neu);
    assert.equal(d.subagentContext, decide(agent(BODY, { model: old })).subagentContext, neu);
  }
  assert.deepEqual(decide(agent(BODY, { model: "claude-opus-5-6" })), { block: false });
  assert.deepEqual(decide(agent(`ROLE: impl\n${BODY}`, { model: "claude-sonnet-5-6" })), {
    block: false,
  });
});
