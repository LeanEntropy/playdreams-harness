import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeReport, validateToolResult } from "./mcp-tool-smoke.mjs";

// G1: result-shape validation is PURE — no live MCP call. The orchestrator
// captures real tool results; this validates them against a tiny schema.

test("a well-formed, non-empty MCP envelope is ok", () => {
  const r = validateToolResult({
    tool: "search_assets",
    input: { query: "player" },
    result: { content: [{ type: "text", text: "3 assets found..." }] },
    schema: { mcpEnvelope: true, nonEmpty: true },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.problems, []);
});

test("a null result is flagged as empty", () => {
  const r = validateToolResult({ tool: "t", input: {}, result: null, schema: {} });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /empty/i.test(p)));
});

test("an MCP envelope with empty / textless content is flagged", () => {
  const empty = validateToolResult({
    tool: "t",
    input: {},
    result: { content: [] },
    schema: { mcpEnvelope: true, nonEmpty: true },
  });
  assert.equal(empty.ok, false);
  assert.ok(empty.problems.some((p) => /empty/i.test(p)));
  const textless = validateToolResult({
    tool: "t",
    input: {},
    result: { content: [{ type: "text", text: "  " }] },
    schema: { mcpEnvelope: true, nonEmpty: true },
  });
  assert.equal(textless.ok, false);
});

test("a missing required field is flagged by name", () => {
  const r = validateToolResult({
    tool: "t",
    input: {},
    result: { foo: 1 },
    schema: { required: ["bar"] },
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /bar/.test(p)));
});

test("a type mismatch (malformed shape) is flagged", () => {
  const r = validateToolResult({
    tool: "t",
    input: {},
    result: { count: "seven" },
    schema: { types: { count: "number" } },
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /count/.test(p) && /number/.test(p)));
});

test("an MCP error envelope (isError) is flagged", () => {
  const r = validateToolResult({
    tool: "t",
    input: {},
    result: { isError: true, content: [{ type: "text", text: "boom" }] },
    schema: { mcpEnvelope: true },
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /error/i.test(p)));
});

test("a malformed envelope (content not an array) is flagged", () => {
  const r = validateToolResult({
    tool: "t",
    input: {},
    result: { content: "nope" },
    schema: { mcpEnvelope: true },
  });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => /content/.test(p)));
});

test("summarizeReport rolls cases into counts + a markdown body with the guardrail", () => {
  const rep = summarizeReport({
    server: "asset-bank",
    cases: [
      { tool: "get_asset_bank_info", ok: true, problems: [] },
      { tool: "search_assets", ok: false, problems: ["empty result: content[] is empty"] },
    ],
  });
  assert.equal(rep.total, 2);
  assert.equal(rep.failed, 1);
  assert.match(rep.markdown, /asset-bank/);
  assert.match(rep.markdown, /search_assets/);
  assert.match(rep.markdown, /empty result/);
  assert.match(rep.markdown, /No rewriting/i); // the human-review guardrail is in the header
});
