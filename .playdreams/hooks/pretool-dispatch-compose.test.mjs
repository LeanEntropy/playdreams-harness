// pretool-dispatch REWRITE COMPOSITION: every core runs on the CURRENT tool_input (the previous
// core's updatedInput), rewrites compose instead of first-writer-wins, and a later deny still wins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatch } from "./pretool-dispatch.mjs";

const payload = { tool_name: "Agent", tool_input: { subagent_type: "civi", prompt: "base" } };
const appender = (name, suffix) => ({
  name,
  run: (p) => ({
    block: false,
    updatedInput: { ...p.tool_input, prompt: `${p.tool_input.prompt}${suffix}` },
  }),
});

test("two rewriting gates compose in order (the second builds on the first)", () => {
  const r = dispatch(payload, [appender("one", "+A"), appender("two", "+B")]);
  assert.equal(r.block, false);
  assert.equal(r.updatedInput.prompt, "base+A+B");
  assert.equal(r.updatedInput.subagent_type, "civi");
  assert.equal(payload.tool_input.prompt, "base", "the original payload is never mutated");
});

test("a later gate inspects the FIRST gate's rewrite, not the original input", () => {
  const seen = [];
  const inspector = {
    name: "inspector",
    run: (p) => {
      seen.push(p.tool_input.prompt);
      return { block: false };
    },
  };
  const r = dispatch(payload, [appender("one", "+A"), inspector]);
  assert.deepEqual(seen, ["base+A"]);
  assert.equal(r.updatedInput.prompt, "base+A");
});

test("a later deny wins over earlier rewrites and carries no updatedInput", () => {
  const denier = {
    name: "denier",
    run: (p) => ({ block: true, reason: `saw ${p.tool_input.prompt}` }),
  };
  const r = dispatch(payload, [appender("one", "+A"), denier, appender("two", "+B")]);
  assert.equal(r.block, true);
  assert.equal(r.gate, "denier");
  assert.equal(r.message, "saw base+A");
  assert.equal(r.updatedInput, undefined);
});

test("no rewriting gate -> no updatedInput; a throwing gate is skipped without losing a rewrite", () => {
  assert.equal(
    dispatch(payload, [{ name: "noop", run: () => ({ block: false }) }]).updatedInput,
    undefined,
  );
  const boom = {
    name: "boom",
    run: () => {
      throw new Error("x");
    },
  };
  const r = dispatch(payload, [appender("one", "+A"), boom, appender("two", "+B")]);
  assert.equal(r.updatedInput.prompt, "base+A+B");
});

test("replay-ceiling: a core's replaySample is collected on allow, and dropped by a later deny", () => {
  const sampler = {
    name: "s",
    run: () => ({ block: false, replaySample: { agent: "jen", r: {} } }),
  };
  assert.deepEqual(dispatch(payload, [sampler]).replaySamples, [{ agent: "jen", r: {} }]);
  const denier = { name: "d", run: () => ({ block: true, reason: "no" }) };
  assert.equal(dispatch(payload, [sampler, denier]).replaySamples, undefined);
});
