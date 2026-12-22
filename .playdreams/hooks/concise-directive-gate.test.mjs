import assert from "node:assert/strict";
import { test } from "node:test";
import { CONCISE_DIRECTIVE, CONCISE_MARKER } from "../scripts/model-router.mjs";
import { conciseVerdict, decide, hasDirective } from "./concise-directive-gate.mjs";
import { decide as floorDecide } from "./model-routing-gate.mjs";

const task = (tool_input) => ({ tool_name: "Task", tool_input });
const BODY = "Implement the deal system per the plan.";

// WARN-ONLY (owner decision 2026-12-22): a style rule never stops a dispatch. A missing directive is
// an ADVISORY warning carrying the exact fix command; nothing here ever denies.
const warns = (d, label) => {
  assert.equal(d.block, false, label);
  assert.equal(d.warn, true, label);
};

test("opus Task without the directive -> allowed with an advisory naming the fix command", () => {
  const d = decide(task({ model: "opus", description: "Implement deals", prompt: BODY }));
  warns(d);
  assert.match(d.reason, /ADVISORY \(concise-directive\)/);
  assert.doesNotMatch(d.reason, /BLOCKED/);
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

test("the marker quoted mid-sentence or backticked -> still warns", () => {
  for (const prompt of [
    `Remember "${CONCISE_MARKER}" when you answer.`,
    `\`${CONCISE_MARKER}\``,
    `Note: ${CONCISE_MARKER}`,
  ]) {
    warns(decide(task({ model: "opus", prompt })), prompt);
  }
});

test("the directive inside a code fence -> still warns (``` and ~~~)", () => {
  for (const f of ["```", "~~~"]) {
    const prompt = `${BODY}\n${f}\n${CONCISE_DIRECTIVE}\n${f}\n`;
    warns(decide(task({ model: "opus", prompt })), f);
  }
  // A fenced quote does not hide a real declaration after the fence closes.
  const both = `\`\`\`\n${CONCISE_MARKER}\n\`\`\`\n${CONCISE_MARKER}`;
  assert.ok(!decide(task({ model: "opus", prompt: both })).warn);
});

test("the directive in `description` does not count; it belongs in the prompt", () => {
  warns(decide(task({ model: "opus", description: CONCISE_MARKER, prompt: BODY })));
});

test("sonnet, haiku and fable Tasks are never gated", () => {
  for (const model of ["sonnet", "haiku", "fable"]) {
    const d = decide(task({ model, prompt: BODY }));
    assert.equal(d.block, false, model);
    assert.ok(!d.warn, model);
  }
});

test("a concrete opus-5.5 model id warns like the tier; an unknown id is silent", () => {
  warns(decide(task({ model: "claude-opus-5-5", prompt: BODY })));
  for (const model of ["inherit", "gpt-5.6-terra"]) {
    const d = decide(task({ model, prompt: BODY }));
    assert.equal(d.block, false, model);
    assert.ok(!d.warn, model);
  }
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

test("verdict states stay distinct: pass / unverifiable / absent, and never fail", () => {
  assert.equal(conciseVerdict(task({ model: "opus", prompt: CONCISE_DIRECTIVE })).status, "pass");
  assert.equal(conciseVerdict(task({ model: "opus", prompt: BODY })).status, "unverifiable");
  assert.equal(conciseVerdict(task({ prompt: BODY })).status, "unverifiable");
  assert.equal(conciseVerdict(task({ model: "sonnet", prompt: BODY })).status, "absent");
});

test("hasDirective is pure line matching", () => {
  assert.equal(hasDirective(`a\n${CONCISE_MARKER}\nb`, CONCISE_MARKER), true);
  assert.equal(hasDirective(`a ${CONCISE_MARKER}`, CONCISE_MARKER), false);
  assert.equal(hasDirective(undefined, CONCISE_MARKER), false);
});

// NO MASKING. The dispatcher is first-block-wins; this gate never denies, so it can never hide the
// reviewer floor's verdict on the same payload.
test("this gate never masks the reviewer floor (it warns, the floor decides)", () => {
  for (const author of ["haiku", "sonnet", "opus", "fable"]) {
    const p = task({
      model: "opus",
      description: "Code review of the deal system",
      prompt: `Review the diff\nBRIEF: reviewer\nAUTHORED-BY: ${author}`,
    });
    warns(decide(p), author);
    assert.equal(floorDecide(p).block, false, author);
  }
});

test("every opus-family id without the directive warns (tier, 5.5 ids, 5.6, a future 6.0); never denies", () => {
  for (const model of [
    "opus",
    "opus-5.5",
    "opus-5-5",
    "claude-opus-5-5",
    "claude-opus-5-6",
    "opus-5.6",
    "claude-opus-6-0",
    "claude-opus-5-6[1m]",
  ]) {
    const d = decide(task({ model, prompt: BODY }));
    warns(d, model);
    assert.match(d.reason, /ADVISORY \(concise-directive\)/, model);
    const want = model === "opus" ? "opus-5.5" : model;
    assert.ok(d.reason.includes(`model-router.mjs concise ${want}`), model);
  }
});

test("an opus-family id WITH the directive -> silent pass", () => {
  for (const model of ["opus", "claude-opus-5-5", "claude-opus-5-6", "claude-opus-6-0"]) {
    const d = decide(task({ model, prompt: `${BODY}\n${CONCISE_MARKER}` }));
    assert.equal(d.block, false, model);
    assert.ok(!d.warn, model);
    assert.equal(d.verdict.status, "pass", model);
  }
});

test("a new sonnet/haiku/fable version is never gated here", () => {
  for (const model of ["claude-sonnet-5-6", "claude-haiku-5-6", "claude-fable-5-3"]) {
    const d = decide(task({ model, prompt: BODY }));
    assert.equal(d.block, false, model);
    assert.ok(!d.warn, model);
  }
});

test("an injected (older) router api also only warns", () => {
  const api = {
    currentModelFor: (t) => (t === "opus" ? "opus-5.5" : null),
    conciseDirective: () => CONCISE_DIRECTIVE,
  };
  warns(decide(task({ model: "opus", prompt: BODY }), api));
});
