import assert from "node:assert/strict";
import { test } from "node:test";
import { CONCISE_DIRECTIVE, CONCISE_MARKER } from "../scripts/model-router.mjs";
import { conciseVerdict, decide, hasDirective } from "./concise-directive-gate.mjs";
import { decide as floorDecide } from "./model-routing-gate.mjs";

const task = (tool_input) => ({ tool_name: "Task", tool_input });
const BODY = "Implement the deal system per the plan.";

test("opus Task without the directive -> denied, and the reason names the fix command", () => {
  const d = decide(task({ model: "opus", description: "Implement deals", prompt: BODY }));
  assert.equal(d.block, true);
  assert.match(d.reason, /BLOCKED \(concise-directive\)/);
  assert.ok(d.reason.includes("node .playdreams/scripts/model-router.mjs concise opus-5.5"));
});

test("opus Task with the pasted directive -> allowed, silent", () => {
  const d = decide(task({ model: "opus", prompt: `${BODY}\n\n${CONCISE_DIRECTIVE}\n` }));
  assert.equal(d.block, false);
  assert.ok(!d.warn);
});

test("the marker line alone suffices; indentation and CRLF are tolerated", () => {
  assert.equal(decide(task({ model: "opus", prompt: `${BODY}\n${CONCISE_MARKER}` })).block, false);
  assert.equal(
    decide(task({ model: "opus", prompt: `x\r\n   ${CONCISE_MARKER}  \r\ny` })).block,
    false,
  );
});

test("the marker quoted mid-sentence or backticked -> still denied", () => {
  for (const prompt of [
    `Remember "${CONCISE_MARKER}" when you answer.`,
    `\`${CONCISE_MARKER}\``,
    `Note: ${CONCISE_MARKER}`,
  ]) {
    assert.equal(decide(task({ model: "opus", prompt })).block, true, prompt);
  }
});

test("the directive inside a code fence -> still denied (``` and ~~~)", () => {
  for (const f of ["```", "~~~"]) {
    const prompt = `${BODY}\n${f}\n${CONCISE_DIRECTIVE}\n${f}\n`;
    assert.equal(decide(task({ model: "opus", prompt })).block, true, f);
  }
  // A fenced quote does not hide a real declaration after the fence closes.
  const both = `\`\`\`\n${CONCISE_MARKER}\n\`\`\`\n${CONCISE_MARKER}`;
  assert.equal(decide(task({ model: "opus", prompt: both })).block, false);
});

test("the directive in `description` does not count; it belongs in the prompt", () => {
  const d = decide(task({ model: "opus", description: CONCISE_MARKER, prompt: BODY }));
  assert.equal(d.block, true);
});

test("sonnet, haiku and fable Tasks are never gated", () => {
  for (const model of ["sonnet", "haiku", "fable"]) {
    const d = decide(task({ model, prompt: BODY }));
    assert.equal(d.block, false, model);
    assert.ok(!d.warn, model);
  }
});

test("a concrete opus-5.5 model id is gated like the tier; an unknown id is not", () => {
  assert.equal(decide(task({ model: "claude-opus-5-5", prompt: BODY })).block, true);
  assert.equal(decide(task({ model: "inherit", prompt: BODY })).block, false);
  assert.equal(decide(task({ model: "gpt-5.6-terra", prompt: BODY })).block, false);
});

// OMITTED MODEL: the subagent inherits the PARENT's model, which a Task payload does not carry.
// Undecidable -> never a deny; but it is not silent either: an UNVERIFIABLE warn when the
// directive is missing, nothing when it is present.
test("omitted model without the directive -> allowed with an UNVERIFIABLE warn naming the fix", () => {
  for (const model of [undefined, "", "   "]) {
    const d = decide(task({ model, prompt: BODY }));
    assert.equal(d.block, false);
    assert.equal(d.warn, true);
    assert.match(d.reason, /UNVERIFIABLE \(concise-directive\)/);
    assert.ok(d.reason.includes("model-router.mjs concise opus-5.5"));
  }
});

test("omitted model with the directive -> allowed, silent", () => {
  const d = decide(task({ prompt: `${CONCISE_DIRECTIVE}\n${BODY}` }));
  assert.equal(d.block, false);
  assert.ok(!d.warn);
});

test("non-Task payloads and garbage never gate and never throw", () => {
  for (const p of [
    null,
    undefined,
    {},
    { tool_name: "Write", tool_input: { model: "opus" } },
    { tool_name: "Task" },
    { tool_name: "Task", tool_input: { model: 42, prompt: 7 } },
  ]) {
    const d = decide(p);
    assert.equal(d.block, false, JSON.stringify(p));
  }
});

test("a stale router without the tier map degrades to allow (namespace + feature detection)", () => {
  const d = decide(task({ model: "opus", prompt: BODY }), null);
  assert.equal(d.block, false);
  assert.equal(d.verdict.status, "absent");
});

test("verdict states stay distinct: pass / fail / unverifiable / absent", () => {
  assert.equal(conciseVerdict(task({ model: "opus", prompt: CONCISE_DIRECTIVE })).status, "pass");
  assert.equal(conciseVerdict(task({ model: "opus", prompt: BODY })).status, "fail");
  assert.equal(conciseVerdict(task({ prompt: BODY })).status, "unverifiable");
  assert.equal(conciseVerdict(task({ model: "sonnet", prompt: BODY })).status, "absent");
});

test("hasDirective is pure line matching", () => {
  assert.equal(hasDirective(`a\n${CONCISE_MARKER}\nb`, CONCISE_MARKER), true);
  assert.equal(hasDirective(`a ${CONCISE_MARKER}`, CONCISE_MARKER), false);
  assert.equal(hasDirective(undefined, CONCISE_MARKER), false);
});

// NO MASKING. The dispatcher is first-block-wins, so two Task gates that could BOTH deny one payload
// would hide the second behind the first. They cannot: this gate denies only an opus-bound model,
// and opus is the top rank, so the reviewer floor can never deny that same payload.
test("the reviewer floor never denies a payload this gate denies (disjoint deny sets)", () => {
  for (const author of ["haiku", "sonnet", "opus", "fable"]) {
    const p = task({
      model: "opus",
      description: "Code review of the deal system",
      prompt: `Review the diff\nBRIEF: reviewer\nAUTHORED-BY: ${author}`,
    });
    assert.equal(decide(p).block, true, author);
    assert.equal(floorDecide(p).block, false, author);
  }
});
