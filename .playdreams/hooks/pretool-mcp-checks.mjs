// The PreToolUse cores for an `mcp__*` tool — pretool-dispatch.mjs loads this module only for MCP
// tool names (A14). Both predicates require their own `mcp__` prefix; anything else gets no check.
import { decide as artActorGate, isArtTool } from "./art-actor-gate.mjs";
import { isGodotMcpTool, decide as mcpActionGate } from "./mcp-action-gate.mjs";
import { isUnityMcpTool, decide as unityMcpActionGate } from "./unity-mcp-action-gate.mjs";
import { bridgeScriptKind, decideBridgeScript } from "./validate-gdscript.mjs";

export function mcpChecks(toolName) {
  // A playdreams art tool: stamp the calling agent class onto its input (`pd_actor`); never blocks.
  if (isArtTool(toolName)) return [{ name: "art-actor-gate", run: (p) => artActorGate(p) }];
  if (isGodotMcpTool(toolName)) {
    // One core: it self-filters to the 11 write actions (the 5 read-only tools
    // pass straight through) and reuses guard-generated / ownership-guard /
    // template-scan-gate internally over the file the action would write.
    return [{ name: "mcp-action-gate", run: (p) => mcpActionGate(p), telemetryGate: "mcp-action" }];
  }
  // An editor bridge's script tools (adapter data) write .gd files outside Write/Edit: the same
  // GDScript rules run over the lines the call synthesizes. The core logs its own event.
  if (bridgeScriptKind(toolName)) {
    return [{ name: "validate-gdscript-bridge", run: (p) => decideBridgeScript(p) }];
  }
  if (isUnityMcpTool(toolName)) {
    // A mutating Unity MCP action on a reference project owes the implementation
    // checkpoint before it executes — the same authorization a code/art Write owes.
    // Read-only Unity tools and non-reference projects pass straight through.
    return [
      {
        name: "unity-mcp-action-gate",
        run: (p) => unityMcpActionGate(p),
        telemetryGate: "unity-mcp-action",
      },
    ];
  }
  return [];
}
