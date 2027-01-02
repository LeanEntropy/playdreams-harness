/**
 * Godot Game Engineering — the pure tool table and dispatch (no MCP SDK).
 *
 * The release build (build-godot-dispatch.mjs) bundles it into dist/dispatch.mjs, which the
 * unified playdreams server imports in-process. Edit here, then rebuild the bundle: a freshness
 * test fails while dist/ lags these sources.
 */

import { TOOLS } from "./tools";
import { ACTION_TOOLS } from "./action-tools";
import {
  SERVER_NAME,
  SERVER_VERSION,
  callKnowledgeTool,
  toolError,
} from "./dispatch-knowledge";
import type { ToolResult } from "./dispatch-knowledge";
import {
  handleCreateScene,
  handleAddNodeToScene,
  handleConnectSignal,
  handleInstanceScene,
  handleRemoveNodeFromScene,
  handleSetNodeProperty,
} from "./actions/scene-actions";
import {
  handleSetProjectSetting,
  handleRegisterAutoload,
  handleAddInputAction,
  handleSetCollisionLayers,
} from "./actions/project-actions";
import {
  handleGetProjectIndex,
  handleValidateProject,
  handleGetDependencyGraph,
  handleGetSignalFlow,
  handleDiagnoseBuildError,
} from "./actions/analysis-actions";
import { handleCreateResource } from "./actions/resource-actions";
import { ensureParserReady } from "./_deps/code-intelligence/tree-sitter-parser";

export { SERVER_NAME, SERVER_VERSION };
export type { ToolResult };

export const ALL_TOOLS = [...TOOLS, ...ACTION_TOOLS];

/** The tools that need the project indexer (web-tree-sitter and its WASM). */
export const INDEXER_TOOLS = ["get_project_index", "get_dependency_graph", "get_signal_flow"];

async function callActionTool(name: string, args: unknown): Promise<ToolResult | null> {
  switch (name) {
    // --- Scene manipulation ---
    case "create_scene":
      return await handleCreateScene(args);
    case "add_node_to_scene":
      return await handleAddNodeToScene(args);
    case "connect_signal":
      return await handleConnectSignal(args);
    case "instance_scene":
      return await handleInstanceScene(args);
    case "remove_node_from_scene":
      return await handleRemoveNodeFromScene(args);
    case "set_node_property":
      return await handleSetNodeProperty(args);

    // --- Project configuration ---
    case "set_project_setting":
      return await handleSetProjectSetting(args);
    case "register_autoload":
      return await handleRegisterAutoload(args);
    case "add_input_action":
      return await handleAddInputAction(args);
    case "set_collision_layers":
      return await handleSetCollisionLayers(args);

    // --- Resource generation ---
    case "create_resource":
      return await handleCreateResource(args);

    // --- Analysis ---
    case "get_project_index":
      return await handleGetProjectIndex(args);
    case "validate_project":
      return await handleValidateProject(args);
    case "diagnose_build_error":
      return await handleDiagnoseBuildError(args);
    case "get_dependency_graph":
      return await handleGetDependencyGraph(args);
    case "get_signal_flow":
      return await handleGetSignalFlow(args);

    default:
      return null;
  }
}

/** Run one tool by its server-local name. Never throws: errors come back as isError results. */
export async function callTool(name: string, args: unknown): Promise<ToolResult> {
  try {
    if (INDEXER_TOOLS.includes(name) && !(await ensureParserReady())) {
      return toolError({
        error: `${name}: the project indexer is not installed (web-tree-sitter and its WASM are missing).`,
        hint: "Run `npm install` in .playdreams/mcp-servers/. Every other Godot tool works without it.",
      });
    }
    const result = callKnowledgeTool(name, args) ?? (await callActionTool(name, args));
    if (result) return result;
    return toolError({
      error: `Unknown tool: ${name}`,
      availableTools: ALL_TOOLS.map((t) => t.name),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[MCP:GodotEng] Error in tool ${name}:`, message);
    return toolError({ error: message, tool: name });
  }
}
