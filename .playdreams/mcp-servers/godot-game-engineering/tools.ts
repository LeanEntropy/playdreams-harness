/**
 * MCP Tool Definitions for Godot Game Engineering
 *
 * Tools:
 * - get_implementation_blueprint: Get full build plan for a genre
 * - get_system_recipe: Get implementation guide for one game system
 * - get_technical_design: Get detailed technical design for a genre
 * - search_addons: Search/filter Godot addons by functional need
 * - get_addon_details: Get full details for one addon including install instructions
 */

import type { Tool } from "./types";

export const TOOLS: Tool[] = [
  {
    name: "get_implementation_blueprint",
    description:
      "Get the complete implementation blueprint for a game genre. Returns: ordered build sequence, collision layer configuration, input action mapping, physics settings, autoload registrations, project.godot settings, project_structure (main scene script that wires all systems via signals, scene hierarchy), and universal_dependencies (shared recipes every game needs). Call this FIRST when starting implementation.",
    inputSchema: {
      type: "object",
      properties: {
        genre_id: {
          type: "string",
          description:
            'Genre identifier (e.g., "platformer_2d", "topdown_shooter_2d", "puzzle_match3", "tank_combat_3d")',
        },
        scope: {
          type: "string",
          enum: ["first_playable"],
          description: 'Build scope (default: "first_playable")',
          default: "first_playable",
        },
      },
      required: ["genre_id"],
    },
  },
  {
    name: "get_system_recipe",
    description:
      "Get a complete implementation recipe for ONE game system in Godot 4.6+. Returns: scene tree structure (.tscn), working GDScript code, file_paths (where to save the script and scene), signal connections, project.godot config requirements, common mistakes to avoid, adaptation_guide (how to customize for your game), inline verification checks, and error recovery guidance. Call this for EACH system in the build order.",
    inputSchema: {
      type: "object",
      properties: {
        system: {
          type: "string",
          description:
            'System type (e.g., "player_movement", "static_environment", "patrol_enemy", "game_manager", "basic_hud")',
        },
        genre_id: {
          type: "string",
          description:
            "Optional genre ID to get genre-tuned variant. If provided, returns genre-specific recipe when available.",
        },
      },
      required: ["system"],
    },
  },
  {
    name: "get_technical_design",
    description:
      'Get a detailed technical design document for a game genre in Godot 4.6+. Returns: architecture overview, GDScript code patterns, scene tree structures, signal flows, system interactions, and constraints. Supports system-level guides with "systems/" prefix (e.g., "systems/controllers/tank-vehicle"). Use after get_implementation_blueprint() to get deeper architectural guidance before writing code.',
    inputSchema: {
      type: "object",
      properties: {
        genre_id: {
          type: "string",
          description:
            'Genre path (e.g., "casual/arcade/platformer", "mid-core/action/roguelike", "systems/controllers/tank-vehicle")',
        },
        type: {
          type: "string",
          enum: ["gameplay", "metagame"],
          description:
            'Design type: "gameplay" (default) for core gameplay architecture, "metagame" for progression/meta-layer systems.',
          default: "gameplay",
        },
      },
      required: ["genre_id"],
    },
  },
  {
    name: "search_addons",
    description:
      "Search/filter Godot addons by functional need. Find addons by what they DO (dialogue, state machines, cameras), not by genre. Returns compact results with name, category, web compatibility, and install complexity. Search without filtering by web_compatible first — results include the web_compatible field so you can assess suitability. Only filter by web_compatible=true if you specifically need to exclude non-web addons.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            'Search query describing the functional need (e.g., "dialogue system", "finite state machine", "camera shake")',
        },
        category: {
          type: "string",
          description:
            "Filter by addon category",
          enum: [
            "dialogue", "state_machine", "ai_behavior", "networking",
            "multiplayer", "ui_framework", "audio", "vfx", "physics",
            "input", "save_load", "localization", "testing",
            "camera", "procedural_generation", "tilemap", "animation",
            "shaders", "debugging", "monetization", "other",
          ],
        },
        web_compatible: {
          type: "boolean",
          description:
            "Optional filter: set true to return only web-compatible addons, false to return only non-web addons. Omit to return all addons regardless of web compatibility.",
        },
        scope: {
          type: "string",
          enum: ["prototype", "full_game", "both"],
          description: "Filter by project scope fit",
        },
        limit: {
          type: "number",
          description: "Max results to return (default: 20)",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_addon_details",
    description:
      "Get full details for one Godot addon including install instructions, pros/cons, version compatibility, and health status. Use after search_addons to get complete information before recommending or installing an addon.",
    inputSchema: {
      type: "object",
      properties: {
        addon_id: {
          type: "string",
          description:
            'The addon slug identifier (e.g., "dialogic-2", "limboai", "phantom-camera")',
        },
      },
      required: ["addon_id"],
    },
  },
  {
    name: "search_recipes",
    description:
      "Search and discover Engineering MCP recipes by keyword. Returns lightweight recipe summaries with preview image URLs and source links — use this to present options to the user before choosing which recipe to implement. Supports filtering by system type and web compatibility. Call get_system_recipe(id) to get the full implementation recipe once the user has chosen. To browse all recipes in a category, pass empty string \"\" with system filter and set limit to 25 (default is 10).",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Search query (e.g., \"fire\", \"water shader\", \"health bar\", \"CRT\"). Pass empty string \"\" to browse all recipes in a category — increase limit to 25 when browsing without a specific query.",
        },
        system: {
          type: "string",
          description:
            "Filter by system type (e.g., \"visual_effects\", \"gameplay\", \"ui\"). Omit to search all systems.",
        },
        web_compatible: {
          type: "boolean",
          description: "If true, only return recipes confirmed working on web export.",
        },
        has_preview: {
          type: "boolean",
          description: "If true, only return recipes that have preview images.",
        },
        limit: {
          type: "number",
          description: "Max results to return (default: 10, max: 25).",
          default: 10,
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_server_info",
    description:
      "Returns version, tool count, and content statistics for this MCP server. Call this at session start to understand what knowledge is available: how many recipes, blueprints, and technical designs are loaded.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
];
