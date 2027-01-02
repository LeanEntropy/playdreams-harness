// Unity MCP mutations must pass the implementation checkpoint before they execute.
// A read-only Unity MCP tool is never gated; a mutating one (or an unknown one —
// fail-closed) on a reference project owes the SAME `implementation-authorized`
// stage a code/art Write owes, and an undecidable gate refuses rather than falling
// open. Shell-driven mutations stay the after-the-fact path; nothing here intercepts them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyTool, decide, isUnityMcpTool } from "./unity-mcp-action-gate.mjs";

const inv = {
  tools: { "mcp__unity__scene-nodes": "read-only", "mcp__unity__script-create": "mutating" },
};
const ref = () => ({
  mode: "reference",
  referenceIntake: { status: "validated" },
  engine: { engine: "unity", engineGate: "resolved" },
});

test("read-only Unity tools pass; mutating ones owe implementation authorization; unknown tools are mutating", () => {
  const authorized = { block: false },
    blocked = { stage: "design", why: "docs/game-brief.md:3 untagged", remedy: "tag it" };
  assert.equal(
    decide(
      { tool_name: "mcp__unity__scene-nodes" },
      { getState: ref, inventory: () => inv, requireStage: () => blocked },
    ).block,
    false,
  );
  const d = decide(
    { tool_name: "mcp__unity__script-create" },
    { getState: ref, inventory: () => inv, requireStage: () => blocked },
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /unmet stage design/);
  assert.equal(
    decide(
      { tool_name: "mcp__unity__script-create" },
      { getState: ref, inventory: () => inv, requireStage: () => null },
    ).block,
    false,
  );
  assert.equal(
    decide(
      { tool_name: "mcp__unity__brand-new-tool" },
      { getState: ref, inventory: () => inv, requireStage: () => blocked },
    ).block,
    true,
    "unknown => mutating",
  );
  assert.equal(
    decide(
      { tool_name: "mcp__unity__script-create" },
      {
        getState: () => ({ project: { mode: "scratch" } }),
        inventory: () => inv,
        requireStage: () => blocked,
      },
    ).block,
    false,
    "ordinary project untouched",
  );
  const boom = decide(
    { tool_name: "mcp__unity__script-create" },
    {
      getState: ref,
      inventory: () => {
        throw new Error("EIO");
      },
      requireStage: () => null,
    },
  );
  assert.equal(boom.block, true);
  assert.match(boom.reason, /UNVERIFIABLE.*EIO/s);
  assert.equal(authorized.block, false); // sanity marker mirrors the authorized shape
});

// Branch coverage the verbatim block does not exercise: a non-Unity tool and an
// absent ledger both pass without ever consulting the inventory or the stage order.
test("non-Unity tools and ledgerless repos pass untouched", () => {
  const boom = () => {
    throw new Error("must not be called");
  };
  assert.equal(
    decide({ tool_name: "Write" }, { getState: boom, inventory: boom, requireStage: boom }).block,
    false,
  );
  assert.equal(
    decide(
      { tool_name: "mcp__unity__script-create" },
      { getState: () => null, inventory: boom, requireStage: boom },
    ).block,
    false,
    "no ledger => an ordinary repo",
  );
  // A reference project whose engine is NOT unity is not this gate's business.
  assert.equal(
    decide(
      { tool_name: "mcp__unity__script-create" },
      {
        getState: () => ({ mode: "reference", engine: { engine: "godot" } }),
        inventory: boom,
        requireStage: boom,
      },
    ).block,
    false,
  );
});

// The post-1.0 Unity-MCP ids (plugin 1.0.0+ replaced the per-action tools with RQL), classified in
// the REAL inventory: read-only ones pass before `implementation-authorized`, mutating ones block.
test("post-1.0 ids on a reference project: rql reads pass, mutations block before authorization", () => {
  const blocked = { stage: "design", why: "docs/game-brief.md:3 untagged", remedy: "tag it" };
  const at = (tool) =>
    decide({ tool_name: `mcp__unity__${tool}` }, { getState: ref, requireStage: () => blocked });
  for (const tool of ["rql-query", "rql-schema", "assetstore-library"])
    assert.equal(at(tool).block, false, `${tool} is read-only`);
  for (const tool of ["rql-mutate", "csharp-exec", "assetstore-add", "tool-set-visibility"]) {
    const d = at(tool);
    assert.equal(d.block, true, `${tool} is mutating`);
    assert.match(d.reason, /unmet stage design/);
  }
});

// Server-key form drift (`mcp__unity__`, `mcp__unity-mcp__`, `mcp__unity_bridge__`) all match;
// classifyTool falls closed on an absent tool and reads both full-id and bare-name inventory keys.
test("isUnityMcpTool matches the server-key variants; classifyTool fails closed", () => {
  assert.equal(isUnityMcpTool("mcp__unity__scene-nodes"), true);
  assert.equal(isUnityMcpTool("mcp__unity-mcp__scene-nodes"), true);
  assert.equal(isUnityMcpTool("mcp__unity_bridge__scene-nodes"), true);
  assert.equal(isUnityMcpTool("mcp__pd_godot_engineering__create_scene"), false);
  assert.equal(isUnityMcpTool("Write"), false);
  assert.equal(classifyTool("mcp__unity__scene-nodes", inv), "read-only");
  assert.equal(classifyTool("mcp__unity__script-create", inv), "mutating");
  assert.equal(classifyTool("mcp__unity__absent", inv), "mutating");
  // Bare-name key (the real mcp-tools.json shape) resolves too.
  assert.equal(
    classifyTool("mcp__unity__scene-create", { tools: { "scene-create": "mutating" } }),
    "mutating",
  );
  assert.equal(
    classifyTool("mcp__unity__type-get-json-schema", {
      tools: { "type-get-json-schema": "read-only" },
    }),
    "read-only",
  );
});
