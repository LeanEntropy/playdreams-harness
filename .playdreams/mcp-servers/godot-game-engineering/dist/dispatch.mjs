// GENERATED from dispatch.ts by the release build (build-godot-dispatch.mjs). Do not edit; rebuild.

// tools.ts
var TOOLS = [
  {
    name: "get_implementation_blueprint",
    description: "Get the complete implementation blueprint for a game genre. Returns: ordered build sequence, collision layer configuration, input action mapping, physics settings, autoload registrations, project.godot settings, project_structure (main scene script that wires all systems via signals, scene hierarchy), and universal_dependencies (shared recipes every game needs). Call this FIRST when starting implementation.",
    inputSchema: {
      type: "object",
      properties: {
        genre_id: {
          type: "string",
          description: 'Genre identifier (e.g., "platformer_2d", "topdown_shooter_2d", "puzzle_match3", "tank_combat_3d")'
        },
        scope: {
          type: "string",
          enum: ["first_playable"],
          description: 'Build scope (default: "first_playable")',
          default: "first_playable"
        }
      },
      required: ["genre_id"]
    }
  },
  {
    name: "get_system_recipe",
    description: "Get a complete implementation recipe for ONE game system in Godot 4.6+. Returns: scene tree structure (.tscn), working GDScript code, file_paths (where to save the script and scene), signal connections, project.godot config requirements, common mistakes to avoid, adaptation_guide (how to customize for your game), inline verification checks, and error recovery guidance. Call this for EACH system in the build order.",
    inputSchema: {
      type: "object",
      properties: {
        system: {
          type: "string",
          description: 'System type (e.g., "player_movement", "static_environment", "patrol_enemy", "game_manager", "basic_hud")'
        },
        genre_id: {
          type: "string",
          description: "Optional genre ID to get genre-tuned variant. If provided, returns genre-specific recipe when available."
        }
      },
      required: ["system"]
    }
  },
  {
    name: "get_technical_design",
    description: 'Get a detailed technical design document for a game genre in Godot 4.6+. Returns: architecture overview, GDScript code patterns, scene tree structures, signal flows, system interactions, and constraints. Supports system-level guides with "systems/" prefix (e.g., "systems/controllers/tank-vehicle"). Use after get_implementation_blueprint() to get deeper architectural guidance before writing code.',
    inputSchema: {
      type: "object",
      properties: {
        genre_id: {
          type: "string",
          description: 'Genre path (e.g., "casual/arcade/platformer", "mid-core/action/roguelike", "systems/controllers/tank-vehicle")'
        },
        type: {
          type: "string",
          enum: ["gameplay", "metagame"],
          description: 'Design type: "gameplay" (default) for core gameplay architecture, "metagame" for progression/meta-layer systems.',
          default: "gameplay"
        }
      },
      required: ["genre_id"]
    }
  },
  {
    name: "search_addons",
    description: "Search/filter Godot addons by functional need. Find addons by what they DO (dialogue, state machines, cameras), not by genre. Returns compact results with name, category, web compatibility, and install complexity. Search without filtering by web_compatible first \u2014 results include the web_compatible field so you can assess suitability. Only filter by web_compatible=true if you specifically need to exclude non-web addons.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: 'Search query describing the functional need (e.g., "dialogue system", "finite state machine", "camera shake")'
        },
        category: {
          type: "string",
          description: "Filter by addon category",
          enum: [
            "dialogue",
            "state_machine",
            "ai_behavior",
            "networking",
            "multiplayer",
            "ui_framework",
            "audio",
            "vfx",
            "physics",
            "input",
            "save_load",
            "localization",
            "testing",
            "camera",
            "procedural_generation",
            "tilemap",
            "animation",
            "shaders",
            "debugging",
            "monetization",
            "other"
          ]
        },
        web_compatible: {
          type: "boolean",
          description: "Optional filter: set true to return only web-compatible addons, false to return only non-web addons. Omit to return all addons regardless of web compatibility."
        },
        scope: {
          type: "string",
          enum: ["prototype", "full_game", "both"],
          description: "Filter by project scope fit"
        },
        limit: {
          type: "number",
          description: "Max results to return (default: 20)"
        }
      },
      required: ["query"]
    }
  },
  {
    name: "get_addon_details",
    description: "Get full details for one Godot addon including install instructions, pros/cons, version compatibility, and health status. Use after search_addons to get complete information before recommending or installing an addon.",
    inputSchema: {
      type: "object",
      properties: {
        addon_id: {
          type: "string",
          description: 'The addon slug identifier (e.g., "dialogic-2", "limboai", "phantom-camera")'
        }
      },
      required: ["addon_id"]
    }
  },
  {
    name: "search_recipes",
    description: 'Search and discover Engineering MCP recipes by keyword. Returns lightweight recipe summaries with preview image URLs and source links \u2014 use this to present options to the user before choosing which recipe to implement. Supports filtering by system type and web compatibility. Call get_system_recipe(id) to get the full implementation recipe once the user has chosen. To browse all recipes in a category, pass empty string "" with system filter and set limit to 25 (default is 10).',
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: 'Search query (e.g., "fire", "water shader", "health bar", "CRT"). Pass empty string "" to browse all recipes in a category \u2014 increase limit to 25 when browsing without a specific query.'
        },
        system: {
          type: "string",
          description: 'Filter by system type (e.g., "visual_effects", "gameplay", "ui"). Omit to search all systems.'
        },
        web_compatible: {
          type: "boolean",
          description: "If true, only return recipes confirmed working on web export."
        },
        has_preview: {
          type: "boolean",
          description: "If true, only return recipes that have preview images."
        },
        limit: {
          type: "number",
          description: "Max results to return (default: 10, max: 25).",
          default: 10
        }
      },
      required: ["query"]
    }
  },
  {
    name: "get_server_info",
    description: "Returns version, tool count, and content statistics for this MCP server. Call this at session start to understand what knowledge is available: how many recipes, blueprints, and technical designs are loaded.",
    inputSchema: {
      type: "object",
      properties: {},
      required: []
    }
  }
];

// action-tools.ts
var ACTION_TOOLS = [
  // ── P0 Tools (Critical) ──────────────────────────────────────────────
  {
    name: "create_scene",
    description: "Create a new .tscn scene file with a root node and optional children. Returns the generated file path.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        scene_path: { type: "string", description: 'Relative path for the scene (e.g., "scenes/player.tscn")' },
        root_name: { type: "string", description: "Name of the root node" },
        root_type: { type: "string", description: 'Godot node type (e.g., "CharacterBody2D", "Control")' },
        children: {
          type: "array",
          description: "Child nodes to add under root",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              type: { type: "string", description: "Godot node type" },
              parent: { type: "string", description: 'Parent path (default ".")' },
              properties: { type: "object", additionalProperties: true }
            },
            required: ["name", "type"]
          }
        },
        script_path: { type: "string", description: "res:// path to attach to root node" },
        uid: { type: "string", description: "Optional UID for the scene resource" }
      },
      required: ["project_path", "scene_path", "root_name", "root_type"]
    }
  },
  {
    name: "add_node_to_scene",
    description: "Add a node to an existing .tscn scene file. Validates node type against known Godot types.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        scene_path: { type: "string", description: 'Relative path to the scene (e.g., "scenes/level.tscn")' },
        node_name: { type: "string", description: "Name for the new node" },
        node_type: { type: "string", description: 'Godot node type (e.g., "Sprite2D", "Timer")' },
        parent: { type: "string", description: '"." for root children (default: ".")' },
        properties: { type: "object", description: "Property overrides in Godot format", additionalProperties: true },
        script_path: { type: "string", description: "res:// path to attach to this node" }
      },
      required: ["project_path", "scene_path", "node_name", "node_type"]
    }
  },
  {
    name: "connect_signal",
    description: "Add a signal connection between nodes in a .tscn scene.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        scene_path: { type: "string", description: "Relative path to the scene file" },
        signal: { type: "string", description: 'Signal name (e.g., "body_entered", "timeout")' },
        from_node: { type: "string", description: 'Node path emitting the signal (e.g., "Area2D")' },
        to_node: { type: "string", description: 'Node path receiving the signal (e.g., ".")' },
        method: { type: "string", description: 'Method to call on receiver (e.g., "_on_area_entered")' }
      },
      required: ["project_path", "scene_path", "signal", "from_node", "to_node", "method"]
    }
  },
  {
    name: "set_project_setting",
    description: "Set a value in project.godot under any section. Creates the section if it doesn't exist.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        section: { type: "string", description: 'Section name (e.g., "application", "display", "physics")' },
        key: { type: "string", description: 'Setting key (e.g., "config/name", "window/size/viewport_width")' },
        value: { type: "string", description: 'Value in Godot format (e.g., "\\"My Game\\"", "1280", "true")' }
      },
      required: ["project_path", "section", "key", "value"]
    }
  },
  {
    name: "register_autoload",
    description: "Register a GDScript file as an autoload singleton in project.godot.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        name: { type: "string", description: 'Singleton name (e.g., "GameManager")' },
        script_path: { type: "string", description: 'res:// path (e.g., "res://scripts/game_manager.gd")' },
        enabled: { type: "boolean", description: "Whether the autoload is enabled (default: true)" }
      },
      required: ["project_path", "name", "script_path"]
    }
  },
  {
    name: "add_input_action",
    description: "Add or update an input action in project.godot with keyboard or mouse bindings.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        action_name: { type: "string", description: 'Action name (e.g., "move_left", "jump")' },
        keys: {
          type: "array",
          description: "Keyboard bindings",
          items: {
            type: "object",
            properties: {
              key: { type: "string", description: 'Key name (e.g., "space", "a", "left")' },
              physical: { type: "boolean", description: "Use physical keycode" }
            },
            required: ["key"]
          }
        },
        mouse_buttons: {
          type: "array",
          description: "Mouse button bindings",
          items: {
            type: "object",
            properties: {
              button_index: { type: "number", description: "1=left, 2=right, 3=middle" }
            },
            required: ["button_index"]
          }
        },
        deadzone: { type: "number", description: "Deadzone threshold (default: 0.5)" }
      },
      required: ["project_path", "action_name", "keys"]
    }
  },
  {
    name: "get_project_index",
    description: "Index the full Godot project and return a summary of scripts, scenes, signal flows, and autoloads. Use this to understand project structure before making changes.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" }
      },
      required: ["project_path"]
    }
  },
  {
    name: "validate_project",
    description: "Run comprehensive project validation: GDScript syntax rules, scene structure checks, and optionally Godot headless validation.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        include_headless: {
          type: "boolean",
          description: "Run godot --headless --quit for deep validation (default: false)"
        }
      },
      required: ["project_path"]
    }
  },
  // ── P1 Tools (High Value) ────────────────────────────────────────────
  {
    name: "instance_scene",
    description: "Add a scene instance (PackedScene reference) to an existing scene. Like dragging a .tscn into another in the editor.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        target_scene_path: { type: "string", description: "Relative path to the host scene" },
        instance_scene_path: { type: "string", description: "res:// path to scene to instance" },
        node_name: { type: "string", description: "Name for the instanced node" },
        parent: { type: "string", description: 'Parent node path (default: ".")' },
        properties: { type: "object", description: "Property overrides (position, etc.)", additionalProperties: true }
      },
      required: ["project_path", "target_scene_path", "instance_scene_path", "node_name"]
    }
  },
  {
    name: "set_collision_layers",
    description: "Configure named collision layers in project.godot and optionally update nodes in scenes.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        dimension: { type: "string", enum: ["2d", "3d"], description: "Physics dimension" },
        layers: {
          type: "object",
          description: 'Layer number to name map (e.g., {"1": "player", "2": "enemies"})',
          additionalProperties: { type: "string" }
        }
      },
      required: ["project_path", "dimension", "layers"]
    }
  },
  {
    name: "create_resource",
    description: "Generate a .tres resource file (Theme, StyleBoxFlat, AudioBusLayout, or GradientTexture2D).",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        resource_path: { type: "string", description: 'Relative path (e.g., "resources/ui_theme.tres")' },
        resource_type: {
          type: "string",
          enum: ["Theme", "StyleBoxFlat", "AudioBusLayout", "GradientTexture2D"]
        },
        config: { type: "object", description: "Type-specific configuration", additionalProperties: true }
      },
      required: ["project_path", "resource_path", "resource_type", "config"]
    }
  },
  {
    name: "get_dependency_graph",
    description: "Get the dependency graph for the project or trace the impact of changes to a specific file.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        target: { type: "string", description: "Script or scene path for impact analysis (omit for full graph)" },
        max_hops: { type: "number", description: "Max dependency depth (default: 3)" }
      },
      required: ["project_path"]
    }
  },
  {
    name: "get_signal_flow",
    description: "Analyze signal emission and connection flow across the project. Maps emitters, receivers, and methods.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        signal_name: { type: "string", description: "Filter to specific signal (omit for all)" }
      },
      required: ["project_path"]
    }
  },
  {
    name: "remove_node_from_scene",
    description: "Remove a node and all its children from a .tscn scene. Also cleans up signal connections referencing removed nodes.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        scene_path: { type: "string", description: "Relative path to the scene file" },
        node_path: { type: "string", description: 'Node to remove (e.g., "Platforms/Platform3")' }
      },
      required: ["project_path", "scene_path", "node_path"]
    }
  },
  {
    name: "diagnose_build_error",
    description: "Analyze Godot build/export error output and return structured diagnostics with classified errors and suggested fixes. Works with GDScript parse errors, web export failures, scene/resource issues, and headless validation output.",
    inputSchema: {
      type: "object",
      properties: {
        error_log: {
          type: "string",
          description: "Raw build error output from Godot (compiler errors, export log, or headless validation output)"
        },
        build_type: {
          type: "string",
          enum: ["export_web", "export_desktop", "headless_validation", "editor_run", "unknown"],
          description: "Type of build that produced the errors (default: unknown)"
        },
        project_path: {
          type: "string",
          description: "Absolute path to the Godot project root (optional, enables dependency tracing for affected files)"
        }
      },
      required: ["error_log"]
    }
  },
  {
    name: "set_node_property",
    description: "Set or update a property value on an existing node in a .tscn scene.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        scene_path: { type: "string", description: "Relative path to the scene file" },
        node_path: { type: "string", description: 'Target node (e.g., ".", "Player", "UI/HealthBar")' },
        property: { type: "string", description: 'Property name (e.g., "position", "visible")' },
        value: { type: "string", description: 'Raw Godot format (e.g., "Vector2(100, 200)", "Color(1, 0, 0, 1)")' }
      },
      required: ["project_path", "scene_path", "node_path", "property", "value"]
    }
  }
];

// knowledge-loader.ts
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// ../../scripts/lib/private-overlay.mjs
import nodeFs from "node:fs";
import nodePath from "node:path";
var DEV = "harness-dev";
var OVERLAY_DIR = [DEV, "private-overlay"];
var DEV_MARKER = [DEV, "_harness-dev.md"];
var OVERLAY_MARKER = "overlay.json";
var MANIFEST = [".playdreams", "template-manifest.json"];
function findPrivateOverlay(root, { fsLike = nodeFs } = {}) {
  try {
    const has = (parts) => fsLike.existsSync(nodePath.join(root, ...parts));
    if (!has(MANIFEST) || !has(DEV_MARKER) || !has([...OVERLAY_DIR, OVERLAY_MARKER])) return null;
    return nodePath.join(root, ...OVERLAY_DIR);
  } catch {
    return null;
  }
}
function overlayPath(root, rel, { fsLike = nodeFs } = {}) {
  const dir = findPrivateOverlay(root, { fsLike });
  if (!dir) return null;
  const p = nodePath.join(dir, ...String(rel).split(/[\\/]/));
  return fsLike.existsSync(p) ? p : null;
}

// knowledge-loader.ts
var KNOWLEDGE_BASE = fileURLToPath(new URL("./resources", new URL("../knowledge-loader.ts", import.meta.url).href));
var PRIVATE_BASE = fileURLToPath(new URL("./resources-private", new URL("../knowledge-loader.ts", import.meta.url).href));
var OVERLAY_BASE = overlayPath(
  path.resolve(KNOWLEDGE_BASE, "..", "..", "..", ".."),
  ".playdreams/mcp-servers/godot-game-engineering/resources-private"
);
var PRIVATE_BASES = OVERLAY_BASE ? [PRIVATE_BASE, OVERLAY_BASE] : [PRIVATE_BASE];
var BASES = [KNOWLEDGE_BASE, ...PRIVATE_BASES];
function listIds(sub) {
  const ids = /* @__PURE__ */ new Set();
  for (const base of BASES) {
    const dir = path.join(base, sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith(".json")) ids.add(f.replace(".json", ""));
  }
  return [...ids];
}
function findFile(sub, id) {
  for (const base of BASES) {
    const p = path.join(base, sub, `${id}.json`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
var recipeCache = /* @__PURE__ */ new Map();
var blueprintCache = /* @__PURE__ */ new Map();
var recipeListCache = null;
var blueprintListCache = null;
var INDEX_PATH = path.join(KNOWLEDGE_BASE, "_index.json");
var indexCache = null;
function listRecipes() {
  if (recipeListCache) {
    return recipeListCache;
  }
  recipeListCache = listIds("recipes");
  return recipeListCache;
}
function listBlueprints() {
  if (blueprintListCache) {
    return blueprintListCache;
  }
  blueprintListCache = listIds("blueprints");
  return blueprintListCache;
}
function getRecipe(recipeId) {
  const cached = recipeCache.get(recipeId);
  if (cached) {
    return cached;
  }
  const filePath = findFile("recipes", recipeId);
  if (!filePath) {
    return null;
  }
  const content = fs.readFileSync(filePath, "utf-8");
  const recipe = JSON.parse(content);
  recipeCache.set(recipeId, recipe);
  return recipe;
}
function getBlueprint(genreId) {
  const cached = blueprintCache.get(genreId);
  if (cached) {
    return cached;
  }
  const filePath = findFile("blueprints", genreId);
  if (!filePath) {
    return null;
  }
  const content = fs.readFileSync(filePath, "utf-8");
  const blueprint = JSON.parse(content);
  blueprintCache.set(genreId, blueprint);
  return blueprint;
}
function findRecipes(system, genreId) {
  const allIds = listRecipes();
  const matches = [];
  for (const id of allIds) {
    const recipe = getRecipe(id);
    if (!recipe || recipe.system !== system) {
      continue;
    }
    if (genreId && recipe.genre_id === genreId) {
      matches.unshift(recipe);
    } else {
      matches.push(recipe);
    }
  }
  return matches;
}
function privateIndexEntries() {
  const out = [];
  for (const base of PRIVATE_BASES) {
    try {
      const raw = fs.readFileSync(path.join(base, "_index.json"), "utf-8");
      out.push(...JSON.parse(raw).entries ?? []);
    } catch {
    }
  }
  return out;
}
function loadIndex() {
  if (indexCache) return indexCache;
  let index;
  try {
    index = JSON.parse(fs.readFileSync(INDEX_PATH, "utf-8"));
  } catch {
    index = { generated_at: "", version: 1, count: 0, entries: [] };
  }
  const seen = new Set(index.entries.map((e) => e.id));
  const extra = privateIndexEntries().filter((e) => !seen.has(e.id) && seen.add(e.id));
  if (extra.length)
    index = { ...index, count: index.entries.length + extra.length, entries: [...index.entries, ...extra] };
  indexCache = index;
  return indexCache;
}
function scoreEntry(entry, query) {
  if (!query) return 1;
  const q2 = query.toLowerCase();
  const words = q2.split(/\s+/).filter(Boolean);
  let score = 0;
  for (const word of words) {
    if (entry.id.includes(word)) score += 30;
    if (entry.title.toLowerCase().includes(word)) score += 25;
    if (entry.tags.some((t) => t.includes(word))) score += 20;
    if (entry.description.toLowerCase().includes(word)) score += 10;
    if (entry.system.includes(word)) score += 5;
  }
  return score;
}
function searchRecipes(query, options = {}) {
  const { system, web_compatible, has_preview, limit = 10 } = options;
  const index = loadIndex();
  return index.entries.filter((entry) => {
    if (system && entry.system !== system) return false;
    if (web_compatible !== void 0 && entry.web_compatible !== web_compatible) return false;
    if (has_preview && entry.preview_images.length === 0) return false;
    return true;
  }).map((entry) => ({ entry, score: scoreEntry(entry, query) })).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(({ entry }) => entry);
}

// technical-design-loader.ts
import * as fs2 from "node:fs";
import * as path2 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var TECHNICAL_DESIGNS_DIR = fileURLToPath2(
  new URL("./resources/technical-designs", new URL("../technical-design-loader.ts", import.meta.url).href)
);
var contentCache = /* @__PURE__ */ new Map();
var listCache = null;
function genreIdToFilename(genreId, type) {
  const base = genreId.replace(/\//g, "__");
  if (type === "metagame") {
    return `${base}_metagame.md`;
  }
  return `${base}.md`;
}
function filenameToGenreId(filename) {
  return filename.replace(/\.md$/, "").replace(/_metagame$/, "").replace(/__/g, "/");
}
function listTechnicalDesigns() {
  if (listCache) {
    return listCache;
  }
  if (!fs2.existsSync(TECHNICAL_DESIGNS_DIR)) {
    return [];
  }
  const files = fs2.readdirSync(TECHNICAL_DESIGNS_DIR);
  const genreIds = /* @__PURE__ */ new Set();
  for (const f of files) {
    if (!f.endsWith(".md")) {
      continue;
    }
    if (f.endsWith("_metagame.md")) {
      continue;
    }
    genreIds.add(filenameToGenreId(f));
  }
  listCache = Array.from(genreIds).sort();
  return listCache;
}
function getTechnicalDesign(genreId, type) {
  const cacheKey = type === "metagame" ? `${genreId}:metagame` : genreId;
  const cached = contentCache.get(cacheKey);
  if (cached !== void 0) {
    return cached;
  }
  const filename = genreIdToFilename(genreId, type);
  const filePath = path2.join(TECHNICAL_DESIGNS_DIR, filename);
  if (!fs2.existsSync(filePath)) {
    return null;
  }
  const content = fs2.readFileSync(filePath, "utf-8");
  contentCache.set(cacheKey, content);
  return content;
}
function hasTechnicalDesign(genreId, type) {
  const filename = genreIdToFilename(genreId, type);
  const filePath = path2.join(TECHNICAL_DESIGNS_DIR, filename);
  return fs2.existsSync(filePath);
}

// _deps/addon-library/addon-loader.ts
import * as fs3 from "node:fs";
import { fileURLToPath as fileURLToPath3 } from "node:url";
var CACHE_FILE = fileURLToPath3(
  new URL("../../resources/addons.json", new URL("../_deps/addon-library/addon-loader.ts", import.meta.url).href)
);
var addonCache = null;
var cacheLoadedAt = null;
var CACHE_TTL_MS = 5 * 60 * 1e3;
function loadAddons() {
  const now = Date.now();
  if (addonCache && cacheLoadedAt && now - cacheLoadedAt < CACHE_TTL_MS) {
    return addonCache;
  }
  if (!fs3.existsSync(CACHE_FILE)) {
    console.error("[AddonLoader] Cache file not found:", CACHE_FILE);
    return [];
  }
  try {
    const content = fs3.readFileSync(CACHE_FILE, "utf-8");
    const data = JSON.parse(content);
    addonCache = data.addons;
    cacheLoadedAt = now;
    return addonCache;
  } catch (error) {
    console.error("[AddonLoader] Failed to load cache:", error);
    return [];
  }
}
function searchAddons(params) {
  let results = loadAddons();
  if (params.category) {
    results = results.filter((a) => a.category === params.category);
  }
  if (params.web_compatible !== void 0) {
    results = results.filter((a) => a.web_compatible === params.web_compatible);
  }
  if (params.scope) {
    results = results.filter(
      (a) => a.scope_fit === params.scope || a.scope_fit === "both"
    );
  }
  if (params.query) {
    const q2 = params.query.toLowerCase();
    results = results.filter(
      (a) => a.name.toLowerCase().includes(q2) || (a.description?.toLowerCase().includes(q2) ?? false) || a.tags.some((t) => t.toLowerCase().includes(q2))
    );
  }
  const limit = params.limit ?? 20;
  return results.slice(0, limit).map((a) => ({
    slug: a.slug,
    name: a.name,
    description: a.description,
    category: a.category,
    web_compatible: a.web_compatible,
    install_complexity: a.install_complexity,
    scope_fit: a.scope_fit,
    github_stars: a.github_stars,
    tags: a.tags
  }));
}
function getAddonDetail(slug) {
  const addons = loadAddons();
  return addons.find((a) => a.slug === slug) ?? null;
}
function listAddonCategories() {
  const addons = loadAddons();
  const categories = /* @__PURE__ */ new Set();
  for (const addon of addons) {
    categories.add(addon.category);
  }
  return Array.from(categories).sort();
}

// dispatch-knowledge.ts
var SERVER_NAME = "godot-game-engineering";
var SERVER_VERSION = "2.0.0";
function toolSuccess(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}
function toolText(text) {
  return { content: [{ type: "text", text }] };
}
function toolError(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    isError: true
  };
}
function missingParam(param) {
  return toolError({ error: `Missing required parameter: ${param}` });
}
function getArg(args, key) {
  return args?.[key];
}
function callKnowledgeTool(name, args) {
  switch (name) {
    case "get_implementation_blueprint": {
      const genreId = getArg(args, "genre_id");
      if (!genreId) {
        return missingParam("genre_id");
      }
      const blueprint = getBlueprint(genreId);
      if (!blueprint) {
        return toolError({
          error: `No blueprint found for genre: ${genreId}`,
          available_genres: listBlueprints(),
          hint: "If your genre is not listed, build from general Godot knowledge and Context7 docs."
        });
      }
      const blueprintData = blueprint;
      const gdGenreId = blueprintData.game_design_genre_id;
      if (gdGenreId) {
        blueprintData.technical_design = {
          genre_id: gdGenreId,
          has_gameplay: hasTechnicalDesign(gdGenreId),
          has_metagame: hasTechnicalDesign(gdGenreId, "metagame"),
          hint: `Call get_technical_design('${gdGenreId}') for detailed gameplay architecture.`
        };
      }
      return toolSuccess(blueprintData);
    }
    case "get_system_recipe": {
      const system = getArg(args, "system");
      if (!system) {
        return missingParam("system");
      }
      const genreId = getArg(args, "genre_id");
      const exactRecipe = getRecipe(system);
      if (exactRecipe) {
        return toolSuccess(exactRecipe);
      }
      const matches = findRecipes(system, genreId);
      if (matches.length > 0) {
        return toolSuccess(matches[0]);
      }
      return toolError({
        error: `No recipe found for system: ${system}${genreId ? ` (genre: ${genreId})` : ""}`,
        available_recipes: listRecipes(),
        hint: "Use Context7 MCP for Godot API docs when no recipe is available (match the lib id to the project's version: godotengine_en_<major>_<minor>, e.g. godotengine_en_4_8)."
      });
    }
    case "get_technical_design": {
      const genreId = getArg(args, "genre_id");
      if (!genreId) {
        return missingParam("genre_id");
      }
      const type = getArg(args, "type") || "gameplay";
      const content = getTechnicalDesign(
        genreId,
        type
      );
      if (!content && type === "metagame") {
        return toolText(
          `No metagame technical design available for '${genreId}'. Core gameplay design is available via get_technical_design('${genreId}').`
        );
      }
      if (!content) {
        return toolError({
          error: `No technical design found for genre: ${genreId}`,
          available_genres: listTechnicalDesigns(),
          hint: "Use the genre path format, e.g. 'casual/arcade/platformer'."
        });
      }
      return toolText(content);
    }
    case "search_addons": {
      const query = getArg(args, "query");
      if (!query) {
        return missingParam("query");
      }
      const typedArgs = args;
      const results = searchAddons({
        query,
        category: getArg(args, "category"),
        web_compatible: typedArgs.web_compatible,
        scope: getArg(args, "scope"),
        limit: typedArgs.limit
      });
      if (results.length === 0) {
        return toolSuccess({
          results: [],
          message: `No addons found matching "${query}"`,
          available_categories: listAddonCategories(),
          hint: "Try a broader search term or different category."
        });
      }
      return toolSuccess({ results, total: results.length });
    }
    case "get_addon_details": {
      const addonId = getArg(args, "addon_id");
      if (!addonId) {
        return missingParam("addon_id");
      }
      const detail = getAddonDetail(addonId);
      if (!detail) {
        return toolError({
          error: `Addon not found: ${addonId}`,
          hint: "Use search_addons to find available addons by name or category."
        });
      }
      return toolSuccess(detail);
    }
    case "search_recipes": {
      const query = getArg(args, "query");
      if (!query) {
        return missingParam("query");
      }
      const typedArgs = args;
      const limit = typedArgs.limit;
      const cappedLimit = Math.min(limit ?? 10, 25);
      const options = {
        system: getArg(args, "system"),
        web_compatible: typedArgs.web_compatible,
        has_preview: typedArgs.has_preview,
        limit: cappedLimit
      };
      const results = searchRecipes(query, options);
      return toolSuccess({ results, total: results.length });
    }
    case "get_server_info": {
      const index = loadIndex();
      const recipes = listRecipes();
      const blueprints = listBlueprints();
      const techDesigns = listTechnicalDesigns();
      return toolSuccess({
        server: SERVER_NAME,
        version: SERVER_VERSION,
        knowledge_tools: TOOLS.length,
        action_tools: ACTION_TOOLS.length,
        total_tools: TOOLS.length + ACTION_TOOLS.length,
        content: {
          recipes: recipes.length,
          blueprints: blueprints.length,
          technical_designs: techDesigns.length,
          index_generated_at: index.generated_at ?? null
        }
      });
    }
    default:
      return null;
  }
}

// actions/scene-actions.ts
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join as join3, dirname } from "node:path";

// _deps/scene-builder/types.ts
var KNOWN_NODE_TYPES = /* @__PURE__ */ new Set([
  // Core
  "Node",
  "Node2D",
  "Node3D",
  "Control",
  "CanvasLayer",
  "CanvasModulate",
  // 2D Physics
  "CharacterBody2D",
  "RigidBody2D",
  "StaticBody2D",
  "Area2D",
  "CollisionShape2D",
  "CollisionPolygon2D",
  "RayCast2D",
  "ShapeCast2D",
  // 3D Physics
  "CharacterBody3D",
  "RigidBody3D",
  "StaticBody3D",
  "Area3D",
  "CollisionShape3D",
  "CollisionPolygon3D",
  "RayCast3D",
  // 2D Visual
  "Sprite2D",
  "AnimatedSprite2D",
  "ColorRect",
  "TextureRect",
  "Line2D",
  "Polygon2D",
  "TileMapLayer",
  "ParallaxBackground",
  "ParallaxLayer",
  "Marker2D",
  "Path2D",
  "PathFollow2D",
  // 3D Visual
  "MeshInstance3D",
  "CSGBox3D",
  "CSGSphere3D",
  "CSGCylinder3D",
  "MultiMeshInstance3D",
  "Marker3D",
  "Path3D",
  "PathFollow3D",
  // Camera / Light
  "Camera2D",
  "Camera3D",
  "DirectionalLight3D",
  "OmniLight3D",
  "SpotLight3D",
  "PointLight2D",
  // Audio
  "AudioStreamPlayer",
  "AudioStreamPlayer2D",
  "AudioStreamPlayer3D",
  // Animation
  "AnimationPlayer",
  "AnimationTree",
  // UI
  "Label",
  "RichTextLabel",
  "Button",
  "TextureButton",
  "LinkButton",
  "OptionButton",
  "CheckBox",
  "CheckButton",
  "LineEdit",
  "TextEdit",
  "SpinBox",
  "ProgressBar",
  "HSlider",
  "VSlider",
  "Panel",
  "PanelContainer",
  "HBoxContainer",
  "VBoxContainer",
  "GridContainer",
  "MarginContainer",
  "CenterContainer",
  "ScrollContainer",
  "TabContainer",
  "HSplitContainer",
  "VSplitContainer",
  "ColorRect",
  "TextureRect",
  "NinePatchRect",
  "SubViewport",
  "SubViewportContainer",
  // Particles
  "GPUParticles2D",
  "GPUParticles3D",
  "CPUParticles2D",
  "CPUParticles3D",
  // Navigation
  "NavigationRegion2D",
  "NavigationRegion3D",
  "NavigationAgent2D",
  "NavigationAgent3D",
  // Timer
  "Timer",
  // HTTP
  "HTTPRequest"
]);

// _deps/scene-builder/id-generator.ts
import { randomBytes } from "node:crypto";
function randomSuffix(length = 5) {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(length);
  let result = "";
  for (let i = 0; i < length; i++) {
    result += chars[bytes[i] % chars.length];
  }
  return result;
}
function generateResourceId(counter, existingIds = /* @__PURE__ */ new Set()) {
  let id;
  let attempts = 0;
  do {
    id = `${counter}_${randomSuffix()}`;
    attempts++;
    if (attempts > 100) {
      throw new Error(
        `Failed to generate unique ID after 100 attempts (counter=${counter})`
      );
    }
  } while (existingIds.has(id));
  return id;
}
function collectExistingIds(extResources, subResources) {
  const ids = /* @__PURE__ */ new Set();
  for (const r of extResources) ids.add(r.id);
  for (const r of subResources) ids.add(r.id);
  return ids;
}

// _deps/scene-builder/parser.ts
function parseAttributes(raw) {
  const attrs = {};
  const re = /(\w+)=(?:"([^"]*?)"|(\S+))/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = m[2] ?? m[3];
  }
  return attrs;
}
function extractExtResourceId(value) {
  const m = value.match(/^ExtResource\(\s*"([^"]+)"\s*\)$/);
  return m?.[1];
}
function parsePropertyLine(line) {
  const idx = line.indexOf("=");
  if (idx === -1) return null;
  const key = line.slice(0, idx).trimEnd();
  const value = line.slice(idx + 1).trimStart();
  if (!key) return null;
  return [key, value];
}
function parseSceneDocument(content) {
  const header = { format: 3, loadSteps: 0 };
  const extResources = [];
  const subResources = [];
  const nodes = [];
  const connections = [];
  let state = "idle";
  let currentSubResource = null;
  let currentNode = null;
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      currentSubResource = null;
      currentNode = null;
      const bracketEnd = line.lastIndexOf("]");
      const inner = line.slice(1, bracketEnd === -1 ? void 0 : bracketEnd);
      const spaceIdx = inner.indexOf(" ");
      const sectionType = spaceIdx === -1 ? inner : inner.slice(0, spaceIdx);
      const attrStr = spaceIdx === -1 ? "" : inner.slice(spaceIdx + 1);
      const attrs = parseAttributes(attrStr);
      switch (sectionType) {
        case "gd_scene": {
          header.format = Number(attrs.format ?? 3);
          header.loadSteps = Number(attrs.load_steps ?? 0);
          if (attrs.uid) header.uid = attrs.uid;
          state = "idle";
          break;
        }
        case "ext_resource": {
          const entry = {
            id: attrs.id ?? "",
            type: attrs.type ?? "",
            path: attrs.path ?? ""
          };
          if (attrs.uid) entry.uid = attrs.uid;
          extResources.push(entry);
          state = "idle";
          break;
        }
        case "sub_resource": {
          currentSubResource = {
            id: attrs.id ?? "",
            type: attrs.type ?? "",
            properties: {}
          };
          subResources.push(currentSubResource);
          state = "sub_resource";
          break;
        }
        case "node": {
          const node = {
            name: attrs.name ?? "",
            properties: {}
          };
          if (attrs.type) node.type = attrs.type;
          if (attrs.parent) node.parent = attrs.parent;
          if (attrs.instance) {
            const ref = extractExtResourceId(attrs.instance);
            if (ref) node.instanceRef = ref;
          }
          currentNode = node;
          nodes.push(currentNode);
          state = "node";
          break;
        }
        case "connection": {
          const conn = {
            signal: attrs.signal ?? "",
            from: attrs.from ?? "",
            to: attrs.to ?? "",
            method: attrs.method ?? ""
          };
          if (attrs.flags !== void 0) conn.flags = Number(attrs.flags);
          connections.push(conn);
          state = "idle";
          break;
        }
        default:
          state = "idle";
          break;
      }
      continue;
    }
    if (state === "sub_resource" && currentSubResource) {
      const prop = parsePropertyLine(line);
      if (prop) currentSubResource.properties[prop[0]] = prop[1];
    } else if (state === "node" && currentNode) {
      const prop = parsePropertyLine(line);
      if (prop) currentNode.properties[prop[0]] = prop[1];
    }
  }
  return { header, extResources, subResources, nodes, connections };
}

// _deps/scene-builder/serializer.ts
function q(value) {
  return `"${value}"`;
}
function serializeHeader(header, loadSteps) {
  const parts = ["[gd_scene"];
  if (loadSteps > 0) {
    parts.push(`load_steps=${loadSteps}`);
  }
  parts.push(`format=${header.format}`);
  if (header.uid) {
    parts.push(`uid=${q(header.uid)}`);
  }
  return `${parts.join(" ")}]`;
}
function serializeExtResource(r) {
  const parts = ["[ext_resource"];
  parts.push(`type=${q(r.type)}`);
  if (r.uid) {
    parts.push(`uid=${q(r.uid)}`);
  }
  parts.push(`path=${q(r.path)}`);
  parts.push(`id=${q(r.id)}`);
  return `${parts.join(" ")}]`;
}
function serializeSubResource(r) {
  const lines = [];
  lines.push(`[sub_resource type=${q(r.type)} id=${q(r.id)}]`);
  for (const [key, value] of Object.entries(r.properties)) {
    lines.push(`${key} = ${value}`);
  }
  return lines.join("\n");
}
function serializeNode(node) {
  const lines = [];
  const parts = ["[node"];
  parts.push(`name=${q(node.name)}`);
  if (node.type) {
    parts.push(`type=${q(node.type)}`);
  }
  if (node.parent !== void 0) {
    parts.push(`parent=${q(node.parent)}`);
  }
  if (node.instanceRef) {
    parts.push(`instance=ExtResource(${q(node.instanceRef)})`);
  }
  lines.push(`${parts.join(" ")}]`);
  for (const [key, value] of Object.entries(node.properties)) {
    lines.push(`${key} = ${value}`);
  }
  return lines.join("\n");
}
function serializeConnection(c) {
  const parts = ["[connection"];
  parts.push(`signal=${q(c.signal)}`);
  parts.push(`from=${q(c.from)}`);
  parts.push(`to=${q(c.to)}`);
  parts.push(`method=${q(c.method)}`);
  if (c.flags !== void 0) {
    parts.push(`flags=${c.flags}`);
  }
  return `${parts.join(" ")}]`;
}
function serializeSceneDocument(doc) {
  const loadSteps = doc.extResources.length + doc.subResources.length || 0;
  const sections = [];
  sections.push(serializeHeader(doc.header, loadSteps));
  if (doc.extResources.length > 0) {
    sections.push(doc.extResources.map(serializeExtResource).join("\n"));
  }
  if (doc.subResources.length > 0) {
    sections.push(doc.subResources.map(serializeSubResource).join("\n\n"));
  }
  if (doc.nodes.length > 0) {
    sections.push(doc.nodes.map(serializeNode).join("\n\n"));
  }
  if (doc.connections.length > 0) {
    sections.push(doc.connections.map(serializeConnection).join("\n\n"));
  }
  return `${sections.join("\n\n")}
`;
}
function createEmptyScene(rootName, rootType) {
  return {
    header: { format: 3, loadSteps: 0 },
    extResources: [],
    subResources: [],
    nodes: [{ name: rootName, type: rootType, properties: {} }],
    connections: []
  };
}

// _deps/scene-builder/mutations.ts
function clone(doc) {
  return structuredClone(doc);
}
function getNodePath(node) {
  if (node.parent === void 0) return ".";
  return node.parent === "." ? node.name : `${node.parent}/${node.name}`;
}
function findNodeByPath(doc, path8) {
  return doc.nodes.find((n) => getNodePath(n) === path8);
}
function requireNode(doc, path8) {
  if (!findNodeByPath(doc, path8)) throw new Error(`Node not found: "${path8}"`);
}
function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
  return dp[m][n];
}
function validateNodeType(type) {
  if (KNOWN_NODE_TYPES.has(type)) return;
  let best = "", bestDist = Number.POSITIVE_INFINITY;
  for (const known of Array.from(KNOWN_NODE_TYPES)) {
    const d = levenshtein(type.toLowerCase(), known.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      best = known;
    }
  }
  const hint = bestDist <= 4 ? ` Did you mean "${best}"?` : "";
  throw new Error(`Unknown node type "${type}".${hint}`);
}
function findInsertIndex(nodes, parent) {
  if (parent === void 0) return 0;
  let lastIndex = -1;
  for (let i = 0; i < nodes.length; i++) {
    const np = getNodePath(nodes[i]);
    if (parent === ".") {
      if (np === "." || nodes[i].parent !== void 0) lastIndex = i;
    } else if (np === parent || np.startsWith(parent + "/")) {
      lastIndex = i;
    }
  }
  return lastIndex === -1 ? nodes.length : lastIndex + 1;
}
function updateLoadSteps(doc) {
  doc.header.loadSteps = doc.extResources.length + doc.subResources.length + 1;
}
function isExtResourceUsed(nodes, id) {
  const ref = `ExtResource("${id}")`;
  return nodes.some(
    (n) => n.instanceRef === id || Object.values(n.properties).some((v) => v.includes(ref))
  );
}
function assertNoDuplicateNode(nodes, name, parent) {
  if (nodes.find((n) => n.name === name && n.parent === parent)) {
    const p = parent ?? "(root)";
    throw new Error('Node "' + name + '" already exists under parent "' + p + '"');
  }
}
function addNode(doc, config) {
  validateNodeType(config.type);
  const out = clone(doc);
  const { parent } = config;
  if (parent === void 0 && out.nodes.some((n) => n.parent === void 0))
    throw new Error("Root node already exists");
  assertNoDuplicateNode(out.nodes, config.name, parent);
  const node = {
    name: config.name,
    type: config.type,
    parent,
    properties: config.properties ? { ...config.properties } : {}
  };
  out.nodes.splice(findInsertIndex(out.nodes, parent), 0, node);
  updateLoadSteps(out);
  return out;
}
function removeNode(doc, nodePath2) {
  requireNode(doc, nodePath2);
  const out = clone(doc);
  const removePaths = /* @__PURE__ */ new Set([nodePath2]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of out.nodes) {
      const np = getNodePath(n);
      if (!removePaths.has(np) && n.parent !== void 0) {
        const parentPath = n.parent === "." ? "." : n.parent;
        if (removePaths.has(parentPath)) {
          removePaths.add(np);
          changed = true;
        }
      }
    }
  }
  out.nodes = out.nodes.filter((n) => !removePaths.has(getNodePath(n)));
  out.connections = out.connections.filter(
    (c) => !removePaths.has(c.from) && !removePaths.has(c.to)
  );
  out.extResources = out.extResources.filter((r) => isExtResourceUsed(out.nodes, r.id));
  updateLoadSteps(out);
  return out;
}
function setNodeProperty(doc, nodePath2, key, value) {
  requireNode(doc, nodePath2);
  const out = clone(doc);
  findNodeByPath(out, nodePath2).properties[key] = value;
  return out;
}
function attachScript(doc, nodePath2, scriptPath) {
  requireNode(doc, nodePath2);
  const { doc: withRes, id } = addExtResource(doc, { type: "Script", path: scriptPath });
  return setNodeProperty(withRes, nodePath2, "script", `ExtResource("${id}")`);
}
function addConnection(doc, config) {
  const dup = doc.connections.find(
    (c) => c.signal === config.signal && c.from === config.from && c.to === config.to && c.method === config.method
  );
  if (dup) throw new Error("Identical connection already exists");
  const out = clone(doc);
  const conn = {
    signal: config.signal,
    from: config.from,
    to: config.to,
    method: config.method
  };
  if (config.flags !== void 0) conn.flags = config.flags;
  out.connections.push(conn);
  return out;
}
function addInstance(doc, config) {
  const { doc: withRes, id } = addExtResource(doc, {
    type: "PackedScene",
    path: config.scenePath
  });
  const out = clone(withRes);
  assertNoDuplicateNode(out.nodes, config.name, config.parent);
  const node = {
    name: config.name,
    parent: config.parent,
    instanceRef: id,
    properties: config.properties ? { ...config.properties } : {}
  };
  out.nodes.splice(findInsertIndex(out.nodes, config.parent), 0, node);
  updateLoadSteps(out);
  return out;
}
function addExtResource(doc, config) {
  const existing = doc.extResources.find((r) => r.path === config.path);
  if (existing) return { doc, id: existing.id };
  const out = clone(doc);
  const ids = collectExistingIds(out.extResources, out.subResources);
  const id = generateResourceId(out.extResources.length + 1, ids);
  const entry = { id, type: config.type, path: config.path };
  if (config.uid) entry.uid = config.uid;
  out.extResources.push(entry);
  updateLoadSteps(out);
  return { doc: out, id };
}

// _deps/scene-builder/project-godot.ts
var KEYCODE_MAP = {
  a: 65,
  b: 66,
  c: 67,
  d: 68,
  e: 69,
  f: 70,
  g: 71,
  h: 72,
  i: 73,
  j: 74,
  k: 75,
  l: 76,
  m: 77,
  n: 78,
  o: 79,
  p: 80,
  q: 81,
  r: 82,
  s: 83,
  t: 84,
  u: 85,
  v: 86,
  w: 87,
  x: 88,
  y: 89,
  z: 90,
  "0": 48,
  "1": 49,
  "2": 50,
  "3": 51,
  "4": 52,
  "5": 53,
  "6": 54,
  "7": 55,
  "8": 56,
  "9": 57,
  space: 32,
  enter: 4194309,
  escape: 4194305,
  tab: 4194306,
  backspace: 4194308,
  left: 4194319,
  right: 4194321,
  up: 4194320,
  down: 4194322,
  shift: 4194325,
  ctrl: 4194326,
  alt: 4194328,
  f1: 4194332,
  f2: 4194333,
  f3: 4194334,
  f4: 4194335,
  f5: 4194336,
  f6: 4194337,
  f7: 4194338,
  f8: 4194339,
  f9: 4194340,
  f10: 4194341,
  f11: 4194342,
  f12: 4194343
};
function parseProjectGodot(content) {
  const lines = content.split(/\r?\n/);
  const doc = {
    configVersion: 5,
    sections: {},
    headerComments: []
  };
  let currentSection = null;
  let multiLineKey = null;
  let multiLineValue = "";
  let braceDepth = 0;
  for (const line of lines) {
    if (multiLineKey !== null && currentSection) {
      multiLineValue += `
${line}`;
      braceDepth += countChar(line, "{") - countChar(line, "}");
      if (braceDepth <= 0) {
        currentSection.entries[multiLineKey] = multiLineValue.trim();
        multiLineKey = null;
        multiLineValue = "";
        braceDepth = 0;
      }
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith(";")) {
      if (currentSection) {
        currentSection.comments.push(trimmed);
      } else {
        doc.headerComments.push(trimmed);
      }
      continue;
    }
    if (!currentSection && trimmed.startsWith("config_version=")) {
      doc.configVersion = Number.parseInt(trimmed.split("=")[1], 10);
      continue;
    }
    const sectionMatch = trimmed.match(/^\[(\S+)\]$/);
    if (sectionMatch) {
      const name = sectionMatch[1];
      currentSection = { name, entries: {}, comments: [] };
      doc.sections[name] = currentSection;
      continue;
    }
    if (currentSection) {
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx > 0) {
        const key = trimmed.slice(0, eqIdx);
        const value = trimmed.slice(eqIdx + 1);
        const openBraces = countChar(value, "{");
        const closeBraces = countChar(value, "}");
        if (openBraces > closeBraces) {
          multiLineKey = key;
          multiLineValue = value;
          braceDepth = openBraces - closeBraces;
        } else {
          currentSection.entries[key] = value;
        }
      }
    }
  }
  return doc;
}
function countChar(s, ch) {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}
function serializeProjectGodot(doc) {
  const parts = [];
  for (const c of doc.headerComments) {
    parts.push(c);
  }
  if (doc.headerComments.length > 0) parts.push("");
  parts.push(`config_version=${doc.configVersion}`);
  parts.push("");
  const sectionNames = Object.keys(doc.sections);
  for (const name of sectionNames) {
    const section = doc.sections[name];
    for (const c of section.comments) {
      parts.push(c);
    }
    parts.push(`[${name}]`);
    parts.push("");
    for (const [key, value] of Object.entries(section.entries)) {
      parts.push(`${key}=${value}`);
    }
    parts.push("");
  }
  return parts.join("\n");
}
function cloneDoc(doc) {
  return {
    configVersion: doc.configVersion,
    headerComments: [...doc.headerComments],
    sections: Object.fromEntries(
      Object.entries(doc.sections).map(([k, s]) => [
        k,
        { name: s.name, entries: { ...s.entries }, comments: [...s.comments] }
      ])
    )
  };
}
function ensureSection(doc, name) {
  if (!doc.sections[name]) {
    doc.sections[name] = { name, entries: {}, comments: [] };
  }
  return doc.sections[name];
}
function setProjectSetting(doc, section, key, value) {
  const next = cloneDoc(doc);
  const sec = ensureSection(next, section);
  sec.entries[key] = value;
  return next;
}
function registerAutoload(doc, name, scriptPath, enabled = true) {
  const prefix = enabled ? "*" : "";
  return setProjectSetting(doc, "autoload", name, `"${prefix}${scriptPath}"`);
}
function serializeKeyEvent(desc) {
  const keycode = KEYCODE_MAP[desc.key.toLowerCase()];
  if (keycode === void 0) {
    throw new Error(`Unknown key name: "${desc.key}"`);
  }
  const physical = desc.physical !== false;
  const physicalKeycode = physical ? keycode : 0;
  const regularKeycode = physical ? 0 : keycode;
  return `Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":${regularKeycode},"physical_keycode":${physicalKeycode},"key_label":0,"unicode":0,"location":0,"echo":false,"script":null)`;
}
function serializeMouseEvent(desc) {
  return `Object(InputEventMouseButton,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"button_mask":0,"position":Vector2(0,0),"global_position":Vector2(0,0),"factor":1.0,"button_index":${desc.buttonIndex},"canceled":false,"pressed":false,"double_click":false,"script":null)`;
}
function addInputAction(doc, action) {
  const deadzone = action.deadzone ?? 0.5;
  const eventStrs = action.events.map((e) => {
    if ("key" in e) return serializeKeyEvent(e);
    if ("buttonIndex" in e) return serializeMouseEvent(e);
    throw new Error("Unknown input event descriptor type");
  });
  const value = `{
"deadzone": ${deadzone},
"events": [${eventStrs.join(", ")}]
}`;
  return setProjectSetting(doc, "input", action.name, value);
}
function setCollisionLayerName(doc, dimension, layerNumber, name) {
  const key = `${dimension}_physics/layer_${layerNumber}`;
  return setProjectSetting(doc, "layer_names", key, `"${name}"`);
}

// _deps/scene-builder/resource-generator.ts
function serializeResource(doc) {
  const lines = [];
  const loadSteps = doc.extResources.length + doc.subResources.length;
  let header = `[gd_resource type="${doc.type}"`;
  if (loadSteps > 0) {
    header += ` load_steps=${loadSteps + 1}`;
  }
  header += " format=3";
  if (doc.uid) {
    header += ` uid="${doc.uid}"`;
  }
  header += "]";
  lines.push(header);
  if (doc.extResources.length > 0) {
    lines.push("");
    for (const res of doc.extResources) {
      let line = `[ext_resource type="${res.type}"`;
      if (res.uid) line += ` uid="${res.uid}"`;
      line += ` path="${res.path}" id="${res.id}"]`;
      lines.push(line);
    }
  }
  for (const sub of doc.subResources) {
    lines.push("");
    lines.push(`[sub_resource type="${sub.type}" id="${sub.id}"]`);
    for (const [key, value] of Object.entries(sub.properties)) {
      lines.push(`${key} = ${value}`);
    }
  }
  if (Object.keys(doc.properties).length > 0) {
    lines.push("");
    lines.push("[resource]");
    for (const [key, value] of Object.entries(doc.properties)) {
      lines.push(`${key} = ${value}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}
function generateTheme(config) {
  const properties = {};
  if (config.defaultFontSize !== void 0) {
    properties["default_font_size"] = String(config.defaultFontSize);
  }
  if (config.labelFontColor) {
    properties["Label/colors/font_color"] = config.labelFontColor;
  }
  if (config.buttonFontColor) {
    properties["Button/colors/font_color"] = config.buttonFontColor;
  }
  const subResources = [];
  if (config.panelBgColor) {
    subResources.push({
      id: "StyleBoxFlat_panel",
      type: "StyleBoxFlat",
      properties: {
        bg_color: config.panelBgColor
      }
    });
    properties["Panel/styles/panel"] = 'SubResource("StyleBoxFlat_panel")';
  }
  if (config.buttonBgColor) {
    subResources.push({
      id: "StyleBoxFlat_button_normal",
      type: "StyleBoxFlat",
      properties: {
        bg_color: config.buttonBgColor,
        corner_radius_top_left: "4",
        corner_radius_top_right: "4",
        corner_radius_bottom_right: "4",
        corner_radius_bottom_left: "4"
      }
    });
    properties["Button/styles/normal"] = 'SubResource("StyleBoxFlat_button_normal")';
  }
  return {
    type: "Theme",
    extResources: [],
    subResources,
    properties
  };
}
function generateStyleBoxFlat(config) {
  const properties = {
    bg_color: config.bgColor
  };
  if (config.borderWidthLeft !== void 0)
    properties.border_width_left = String(config.borderWidthLeft);
  if (config.borderWidthTop !== void 0)
    properties.border_width_top = String(config.borderWidthTop);
  if (config.borderWidthRight !== void 0)
    properties.border_width_right = String(config.borderWidthRight);
  if (config.borderWidthBottom !== void 0)
    properties.border_width_bottom = String(config.borderWidthBottom);
  if (config.borderColor) properties.border_color = config.borderColor;
  if (config.cornerRadiusTL !== void 0)
    properties.corner_radius_top_left = String(config.cornerRadiusTL);
  if (config.cornerRadiusTR !== void 0)
    properties.corner_radius_top_right = String(config.cornerRadiusTR);
  if (config.cornerRadiusBR !== void 0)
    properties.corner_radius_bottom_right = String(config.cornerRadiusBR);
  if (config.cornerRadiusBL !== void 0)
    properties.corner_radius_bottom_left = String(config.cornerRadiusBL);
  return {
    type: "StyleBoxFlat",
    extResources: [],
    subResources: [],
    properties
  };
}
function generateAudioBusLayout(buses) {
  const properties = {};
  for (let i = 0; i < buses.length; i++) {
    const bus = buses[i];
    const prefix = `bus/${i}`;
    properties[`${prefix}/name`] = `"${bus.name}"`;
    if (bus.volume !== void 0) {
      properties[`${prefix}/volume_db`] = String(bus.volume);
    }
    if (bus.mute) {
      properties[`${prefix}/mute`] = "true";
    }
    if (bus.solo) {
      properties[`${prefix}/solo`] = "true";
    }
  }
  return {
    type: "AudioBusLayout",
    extResources: [],
    subResources: [],
    properties
  };
}
function generateGradientTexture(config) {
  const subResources = [
    {
      id: "Gradient_main",
      type: "Gradient",
      properties: {
        colors: `PackedColorArray(${config.colors.join(", ")})`
      }
    }
  ];
  const properties = {
    gradient: 'SubResource("Gradient_main")'
  };
  if (config.width !== void 0) properties.width = String(config.width);
  if (config.height !== void 0) properties.height = String(config.height);
  if (config.fillFrom) properties.fill_from = config.fillFrom;
  if (config.fillTo) properties.fill_to = config.fillTo;
  return {
    type: "GradientTexture2D",
    extResources: [],
    subResources,
    properties
  };
}

// actions/scene-actions.ts
function actionSuccess(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}
function actionError(error) {
  return { content: [{ type: "text", text: JSON.stringify({ error }, null, 2) }], isError: true };
}
function getArg2(args, key) {
  return args?.[key];
}
function requireArg(args, key) {
  const val = getArg2(args, key);
  if (!val) throw new Error(`Missing required parameter: ${key}`);
  return val;
}
async function writeScene(fullPath, doc) {
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, serializeSceneDocument(doc), "utf-8");
}
async function readAndParse(fullPath) {
  const content = await readFile(fullPath, "utf-8");
  return parseSceneDocument(content);
}
async function handleCreateScene(args) {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const rootName = requireArg(args, "root_name");
    const rootType = requireArg(args, "root_type");
    const scriptPath = getArg2(args, "script_path");
    const uid = getArg2(args, "uid");
    const children = args?.children;
    let doc = createEmptyScene(rootName, rootType);
    if (uid) doc.header.uid = uid;
    if (scriptPath) doc = attachScript(doc, rootName, scriptPath);
    if (children) {
      for (const child of children) {
        doc = addNode(doc, {
          name: child.name,
          type: child.type,
          parent: child.parent ?? ".",
          properties: child.properties
        });
      }
    }
    const fullPath = join3(projectPath, scenePath);
    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Created scene ${scenePath}` });
  } catch (e) {
    return actionError(e.message);
  }
}
async function handleAddNodeToScene(args) {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const nodeName = requireArg(args, "node_name");
    const nodeType = requireArg(args, "node_type");
    const parent = getArg2(args, "parent") ?? ".";
    const scriptPath = getArg2(args, "script_path");
    const properties = args?.properties;
    const fullPath = join3(projectPath, scenePath);
    let doc = await readAndParse(fullPath);
    doc = addNode(doc, { name: nodeName, type: nodeType, parent, properties });
    if (scriptPath) {
      const nodePath2 = parent === "." ? nodeName : `${parent}/${nodeName}`;
      doc = attachScript(doc, nodePath2, scriptPath);
    }
    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Added ${nodeName} to ${scenePath}` });
  } catch (e) {
    return actionError(e.message);
  }
}
async function handleConnectSignal(args) {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const signal = requireArg(args, "signal");
    const from = requireArg(args, "from_node");
    const to = requireArg(args, "to_node");
    const method = requireArg(args, "method");
    const fullPath = join3(projectPath, scenePath);
    let doc = await readAndParse(fullPath);
    doc = addConnection(doc, { signal, from, to, method });
    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Connected signal ${signal}` });
  } catch (e) {
    return actionError(e.message);
  }
}
async function handleInstanceScene(args) {
  try {
    const projectPath = requireArg(args, "project_path");
    const targetScenePath = requireArg(args, "target_scene_path");
    const instanceScenePath = requireArg(args, "instance_scene_path");
    const nodeName = requireArg(args, "node_name");
    const parent = getArg2(args, "parent");
    const properties = args?.properties;
    const fullPath = join3(projectPath, targetScenePath);
    let doc = await readAndParse(fullPath);
    doc = addInstance(doc, { name: nodeName, parent, scenePath: instanceScenePath, properties });
    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [targetScenePath], message: `Instanced ${instanceScenePath} as ${nodeName}` });
  } catch (e) {
    return actionError(e.message);
  }
}
async function handleRemoveNodeFromScene(args) {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const nodePath2 = requireArg(args, "node_path");
    const fullPath = join3(projectPath, scenePath);
    let doc = await readAndParse(fullPath);
    doc = removeNode(doc, nodePath2);
    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Removed node ${nodePath2}` });
  } catch (e) {
    return actionError(e.message);
  }
}
async function handleSetNodeProperty(args) {
  try {
    const projectPath = requireArg(args, "project_path");
    const scenePath = requireArg(args, "scene_path");
    const nodePath2 = requireArg(args, "node_path");
    const property = requireArg(args, "property");
    const value = requireArg(args, "value");
    const fullPath = join3(projectPath, scenePath);
    let doc = await readAndParse(fullPath);
    doc = setNodeProperty(doc, nodePath2, property, value);
    await writeScene(fullPath, doc);
    return actionSuccess({ filesModified: [scenePath], message: `Set ${property} on ${nodePath2}` });
  } catch (e) {
    return actionError(e.message);
  }
}

// actions/project-actions.ts
import { readFile as readFile2, writeFile as writeFile3 } from "node:fs/promises";
import path4 from "node:path";

// actions/resource-actions.ts
import { writeFile as writeFile2, mkdir as mkdir2 } from "node:fs/promises";
import path3 from "node:path";
function actionSuccess2(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}
function actionError2(error) {
  return {
    content: [{ type: "text", text: JSON.stringify({ error }, null, 2) }],
    isError: true
  };
}
async function handleCreateResource(args) {
  try {
    const typedArgs = args;
    const projectPath = typedArgs.project_path;
    const resourcePath = typedArgs.resource_path;
    const resourceType = typedArgs.resource_type;
    const config = typedArgs.config;
    if (!projectPath) return actionError2("Missing required parameter: project_path");
    if (!resourcePath) return actionError2("Missing required parameter: resource_path");
    if (!resourceType) return actionError2("Missing required parameter: resource_type");
    if (!config) return actionError2("Missing required parameter: config");
    let doc;
    switch (resourceType) {
      case "Theme":
        doc = generateTheme(config);
        break;
      case "StyleBoxFlat":
        doc = generateStyleBoxFlat(config);
        break;
      case "AudioBusLayout":
        doc = generateAudioBusLayout(
          config.buses
        );
        break;
      case "GradientTexture2D":
        doc = generateGradientTexture(
          config
        );
        break;
      default:
        return actionError2(
          `Unsupported resource type: ${resourceType}. Supported: Theme, StyleBoxFlat, AudioBusLayout, GradientTexture2D`
        );
    }
    const content = serializeResource(doc);
    const fullPath = path3.join(projectPath, resourcePath);
    await mkdir2(path3.dirname(fullPath), { recursive: true });
    await writeFile2(fullPath, content, "utf-8");
    return actionSuccess2({
      success: true,
      filesModified: [resourcePath],
      message: `Created ${resourceType} resource at ${resourcePath}`
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return actionError2(message);
  }
}

// actions/project-actions.ts
async function readAndParseProject(projectPath) {
  const filePath = path4.join(projectPath, "project.godot");
  const content = await readFile2(filePath, "utf-8");
  return { filePath, doc: parseProjectGodot(content) };
}
async function serializeAndWrite(filePath, doc) {
  await writeFile3(filePath, serializeProjectGodot(doc), "utf-8");
}
async function handleSetProjectSetting(args) {
  try {
    const a = args;
    if (!a.project_path) return actionError2("Missing required parameter: project_path");
    if (!a.section) return actionError2("Missing required parameter: section");
    if (!a.key) return actionError2("Missing required parameter: key");
    if (a.value === void 0) return actionError2("Missing required parameter: value");
    const { filePath, doc } = await readAndParseProject(a.project_path);
    const updated = setProjectSetting(doc, a.section, a.key, a.value);
    await serializeAndWrite(filePath, updated);
    return actionSuccess2({
      success: true,
      filesModified: ["project.godot"],
      message: `Set [${a.section}] ${a.key}`
    });
  } catch (error) {
    return actionError2(error instanceof Error ? error.message : String(error));
  }
}
async function handleRegisterAutoload(args) {
  try {
    const a = args;
    if (!a.project_path) return actionError2("Missing required parameter: project_path");
    if (!a.name) return actionError2("Missing required parameter: name");
    if (!a.script_path) return actionError2("Missing required parameter: script_path");
    const { filePath, doc } = await readAndParseProject(a.project_path);
    const enabled = a.enabled !== false;
    const updated = registerAutoload(doc, a.name, a.script_path, enabled);
    await serializeAndWrite(filePath, updated);
    return actionSuccess2({
      success: true,
      filesModified: ["project.godot"],
      message: `Registered autoload "${a.name}" -> ${a.script_path}`
    });
  } catch (error) {
    return actionError2(error instanceof Error ? error.message : String(error));
  }
}
async function handleAddInputAction(args) {
  try {
    const a = args;
    if (!a.project_path) return actionError2("Missing required parameter: project_path");
    if (!a.action_name) return actionError2("Missing required parameter: action_name");
    if (!a.keys) return actionError2("Missing required parameter: keys");
    const keys = a.keys;
    const mouseButtons = a.mouse_buttons ?? [];
    const events = [
      ...keys.map((k) => ({ key: k.key, physical: k.physical ?? true })),
      ...mouseButtons.map((m) => ({ buttonIndex: m.button_index }))
    ];
    const action = {
      name: a.action_name,
      deadzone: a.deadzone ?? 0.5,
      events
    };
    const { filePath, doc } = await readAndParseProject(a.project_path);
    const updated = addInputAction(doc, action);
    await serializeAndWrite(filePath, updated);
    return actionSuccess2({
      success: true,
      filesModified: ["project.godot"],
      message: `Added input action "${a.action_name}" with ${events.length} event(s)`
    });
  } catch (error) {
    return actionError2(error instanceof Error ? error.message : String(error));
  }
}
async function handleSetCollisionLayers(args) {
  try {
    const a = args;
    if (!a.project_path) return actionError2("Missing required parameter: project_path");
    if (!a.dimension) return actionError2("Missing required parameter: dimension");
    if (!a.layers) return actionError2("Missing required parameter: layers");
    const dimension = a.dimension;
    const layers = a.layers;
    const { filePath, doc } = await readAndParseProject(a.project_path);
    let current = doc;
    for (const [num, name] of Object.entries(layers)) {
      current = setCollisionLayerName(current, dimension, Number(num), name);
    }
    await serializeAndWrite(filePath, current);
    return actionSuccess2({
      success: true,
      filesModified: ["project.godot"],
      message: `Set ${Object.keys(layers).length} collision layer name(s) for ${dimension}`
    });
  } catch (error) {
    return actionError2(error instanceof Error ? error.message : String(error));
  }
}

// actions/analysis-actions.ts
import { readFile as readFile3, readdir } from "node:fs/promises";
import path7 from "node:path";
import { execFile } from "node:child_process";

// _deps/code-intelligence/project-indexer.ts
import { existsSync as existsSync4, readdirSync as readdirSync3, readFileSync as readFileSync4, statSync, writeFileSync } from "node:fs";
import { join as join4, relative } from "node:path";

// _deps/code-intelligence/tree-sitter-parser.ts
import { createHash } from "node:crypto";
import { fileURLToPath as fileURLToPath4 } from "node:url";
var RUNTIME_WASM = fileURLToPath4(new URL("./web-tree-sitter.wasm", new URL("../_deps/code-intelligence/tree-sitter-parser.ts", import.meta.url).href));
var GRAMMAR_WASM = fileURLToPath4(new URL("./tree-sitter-gdscript.wasm", new URL("../_deps/code-intelligence/tree-sitter-parser.ts", import.meta.url).href));
var parserInstance = null;
var treeSitterAvailable = null;
var initPromise = null;
async function ensureParserReady() {
  if (treeSitterAvailable !== null) return treeSitterAvailable;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const { Language, Parser } = await import("web-tree-sitter");
      await Parser.init({
        locateFile: () => RUNTIME_WASM
      });
      const language = await Language.load(GRAMMAR_WASM);
      const parser = new Parser();
      parser.setLanguage(language);
      parserInstance = parser;
      treeSitterAvailable = true;
    } catch (error) {
      console.warn(
        "[CodeIntelligence] Tree-sitter (WASM) not available:",
        error instanceof Error ? error.message : error
      );
      treeSitterAvailable = false;
    }
    return treeSitterAvailable;
  })();
  return initPromise;
}
function getParserInstance() {
  if (!parserInstance) {
    throw new Error(
      "Tree-sitter (WASM) parser is not initialized. Call `await ensureParserReady()` before parsing."
    );
  }
  return parserInstance;
}
function parseTree(content) {
  const tree = getParserInstance().parse(content);
  if (!tree) {
    throw new Error("Tree-sitter (WASM) failed to parse content (returned null).");
  }
  return tree;
}
var LIFECYCLE_METHODS = [
  "_ready",
  "_process",
  "_physics_process",
  "_input",
  "_unhandled_input",
  "_enter_tree",
  "_exit_tree",
  "_init"
];
function getLineNumber(node) {
  return node.startPosition.row + 1;
}
function getNodeText(node) {
  return node.text;
}
function findChild(node, type) {
  return node.children.find((child) => child.type === type) ?? null;
}
function findAllDescendants(node, type) {
  const results = [];
  function traverse(n) {
    if (n.type === type) results.push(n);
    for (const child of n.children) traverse(child);
  }
  traverse(node);
  return results;
}
function parseParameters(paramsNode) {
  if (!paramsNode) return [];
  const validTypes = ["typed_parameter", "default_parameter", "identifier"];
  const paramNodes = paramsNode.children.filter((c) => validTypes.includes(c.type));
  return paramNodes.map((param) => {
    if (param.type === "identifier") {
      return { name: getNodeText(param) };
    }
    const nameNode = findChild(param, "identifier");
    const typeNode = findChild(param, "type");
    const base = {
      name: nameNode ? getNodeText(nameNode) : "",
      type: typeNode ? getNodeText(typeNode) : void 0
    };
    if (param.type === "default_parameter") {
      const defaultNode = param.children.find(
        (c) => c.type !== "identifier" && c.type !== "type" && c.type !== ":"
      );
      return { ...base, default: defaultNode ? getNodeText(defaultNode) : void 0 };
    }
    return base;
  });
}
function extractClassName(tree) {
  const classNameNodes = findAllDescendants(tree.rootNode, "class_name_statement");
  if (classNameNodes.length === 0) return void 0;
  const node = classNameNodes[0];
  const nameNode = findChild(node, "name") ?? findChild(node, "identifier");
  return nameNode ? getNodeText(nameNode) : void 0;
}
function extractExtends(tree) {
  const extendsNodes = findAllDescendants(tree.rootNode, "extends_statement");
  if (extendsNodes.length === 0) return void 0;
  const node = extendsNodes[0];
  const validTypes = ["identifier", "name", "type"];
  const child = node.children.find((c) => validTypes.includes(c.type));
  if (child) return getNodeText(child);
  const text = getNodeText(node);
  return text.match(/extends\s+([A-Za-z_]\w*)/)?.[1];
}
function extractFunctions(tree) {
  return findAllDescendants(tree.rootNode, "function_definition").map((func) => {
    const nameNode = findChild(func, "name");
    if (!nameNode) return null;
    const name = getNodeText(nameNode);
    const returnTypeNode = findChild(func, "return_type");
    return {
      name,
      params: parseParameters(findChild(func, "parameters")),
      returnType: returnTypeNode ? getNodeText(returnTypeNode).replace("->", "").trim() : void 0,
      line: getLineNumber(func),
      isPrivate: name.startsWith("_") && !LIFECYCLE_METHODS.includes(name),
      isCallback: name.startsWith("_on_"),
      isLifecycle: LIFECYCLE_METHODS.includes(name)
    };
  }).filter((f) => f !== null);
}
function extractSignals(tree) {
  return findAllDescendants(tree.rootNode, "signal_statement").map((sig) => {
    const nameNode = findChild(sig, "name") ?? findChild(sig, "identifier");
    if (!nameNode) return null;
    const params = parseParameters(findChild(sig, "parameters"));
    return {
      name: getNodeText(nameNode),
      params: params.length > 0 ? params : void 0,
      line: getLineNumber(sig)
    };
  }).filter((s) => s !== null);
}
function extractExports(tree) {
  const varStatementTypes = ["variable_statement", "export_variable_statement", "onready_variable_statement"];
  const varStatements = varStatementTypes.flatMap(
    (type) => findAllDescendants(tree.rootNode, type)
  );
  return varStatements.map((varNode) => {
    const text = getNodeText(varNode);
    if (!text.includes("@export")) return null;
    const nameNode = findChild(varNode, "name") ?? findChild(varNode, "identifier");
    if (!nameNode) return null;
    const typeNode = findChild(varNode, "type");
    const defaultNode = findChild(varNode, "expression");
    return {
      name: getNodeText(nameNode),
      type: typeNode ? getNodeText(typeNode) : "Variant",
      default: defaultNode ? getNodeText(defaultNode) : void 0,
      hint: text.match(/@export\(([^)]+)\)/)?.[1],
      line: getLineNumber(varNode)
    };
  }).filter((e) => e !== null);
}
function extractSignalEmissions(tree, declaredSignals) {
  const signalNames = new Set(declaredSignals.map((s) => s.name));
  return findAllDescendants(tree.rootNode, "call").map((call) => {
    const text = getNodeText(call);
    const line = getLineNumber(call);
    const emitMatch = text.match(/emit_signal\s*\(\s*["']([^"']+)["']/);
    if (emitMatch) return { signal: emitMatch[1], line };
    const signalEmitMatch = text.match(/([A-Za-z_]\w*)\.emit\s*\(/);
    if (signalEmitMatch && signalNames.has(signalEmitMatch[1])) {
      return { signal: signalEmitMatch[1], line };
    }
    return null;
  }).filter((e) => e !== null);
}
function extractSignalConnections(tree) {
  const connections = [];
  const connectRegex = /\.connect\s*\(\s*["']?([A-Za-z_]\w*)["']?\s*,\s*(?:self\s*,\s*)?["']?([A-Za-z_]\w*)["']?/;
  for (const call of findAllDescendants(tree.rootNode, "call")) {
    const match = getNodeText(call).match(connectRegex);
    if (match) {
      connections.push({
        signal: match[1],
        handler: match[2],
        line: getLineNumber(call)
      });
    }
  }
  return connections;
}
function extractNodeAccesses(tree) {
  const accesses = /* @__PURE__ */ new Set();
  for (const call of findAllDescendants(tree.rootNode, "call")) {
    const match = getNodeText(call).match(/get_node\s*\(\s*["']([^"']+)["']\s*\)/);
    if (match) accesses.add(match[1]);
  }
  for (const node of findAllDescendants(tree.rootNode, "get_node")) {
    const match = getNodeText(node).match(/\$"?([^"]+)"?/);
    if (match) accesses.add(match[1]);
  }
  for (const match of tree.rootNode.text.matchAll(/\$([A-Za-z0-9_/]+)/g)) {
    accesses.add(match[1]);
  }
  return [...accesses];
}
function extractPreloads(tree) {
  const preloads = /* @__PURE__ */ new Set();
  for (const call of findAllDescendants(tree.rootNode, "call")) {
    const match = getNodeText(call).match(/(?:preload|load)\s*\(\s*["']([^"']+)["']\s*\)/);
    if (match) {
      const path8 = match[1].replace(/^res:\/\//, "");
      preloads.add(path8);
    }
  }
  return [...preloads];
}
function parseGdScriptAST(content, filePath, lastModified) {
  const tree = parseTree(content);
  const signals = extractSignals(tree);
  return {
    path: filePath,
    className: extractClassName(tree),
    extends: extractExtends(tree),
    functions: extractFunctions(tree),
    signals,
    exports: extractExports(tree),
    emitsSignals: extractSignalEmissions(tree, signals),
    connectsSignals: extractSignalConnections(tree),
    nodeAccesses: extractNodeAccesses(tree),
    preloads: extractPreloads(tree),
    checksum: createHash("md5").update(content).digest("hex"),
    lastModified
  };
}

// _deps/code-intelligence/scene-parser.ts
import { createHash as createHash2 } from "node:crypto";
var PATTERNS = {
  // External resources (scripts, scenes, etc.)
  extResource: /\[ext_resource[^\]]*path="([^"]+)"[^\]]*type="([^"]+)"[^\]]*id="([^"]+)"/g,
  // Node definitions
  nodeHeader: /\[node\s+name="([^"]+)"(?:\s+type="([^"]+)")?(?:\s+parent="([^"]*)")?/g,
  // Script attachment
  scriptAttach: /script\s*=\s*ExtResource\s*\(\s*"([^"]+)"\s*\)/,
  // Scene instances
  sceneInstance: /instance\s*=\s*ExtResource\s*\(\s*"([^"]+)"\s*\)/,
  // Signal connections (at end of file)
  connection: /\[connection\s+signal="([^"]+)"\s+from="([^"]*)"\s+to="([^"]*)"\s+method="([^"]+)"\]/g
};
function parseScene(content, filePath, lastModified) {
  const checksum = createHash2("md5").update(content).digest("hex");
  const extResources = /* @__PURE__ */ new Map();
  let resMatch;
  const resPattern = new RegExp(PATTERNS.extResource.source, "gm");
  while ((resMatch = resPattern.exec(content)) !== null) {
    let path8 = resMatch[1];
    if (path8.startsWith("res://")) {
      path8 = path8.slice(6);
    }
    extResources.set(resMatch[3], { path: path8, type: resMatch[2] });
  }
  let rootType = "Node";
  let rootName = "Root";
  const nodePattern = new RegExp(PATTERNS.nodeHeader.source, "gm");
  const firstNodeMatch = nodePattern.exec(content);
  if (firstNodeMatch) {
    rootName = firstNodeMatch[1];
    rootType = firstNodeMatch[2] || "Node";
  }
  let attachedScript;
  const scriptMatch = content.match(PATTERNS.scriptAttach);
  if (scriptMatch) {
    const resourceId = scriptMatch[1];
    const resource = extResources.get(resourceId);
    if (resource && resource.type === "Script") {
      attachedScript = resource.path;
    }
  }
  const signalConnections = [];
  let connMatch;
  const connPattern = new RegExp(PATTERNS.connection.source, "gm");
  while ((connMatch = connPattern.exec(content)) !== null) {
    signalConnections.push({
      signal: connMatch[1],
      from: connMatch[2] || ".",
      to: connMatch[3] || ".",
      method: connMatch[4]
    });
  }
  const instancedScenes = [];
  for (const [, resource] of extResources) {
    if (resource.type === "PackedScene") {
      instancedScenes.push(resource.path);
    }
  }
  return {
    path: filePath,
    rootType,
    rootName,
    attachedScript,
    signalConnections,
    instancedScenes,
    checksum,
    lastModified
  };
}

// _deps/code-intelligence/project-indexer.ts
var INDEX_VERSION = "1.0.0";
var SKIP_DIRS = /* @__PURE__ */ new Set([
  ".git",
  ".godot",
  "web-build",
  ".playdreams",
  "node_modules",
  ".import"
]);
var SCRIPT_EXTENSIONS = /* @__PURE__ */ new Set([".gd"]);
var SCENE_EXTENSIONS = /* @__PURE__ */ new Set([".tscn", ".scn"]);
function findFiles(dir, extensions, baseDir) {
  const files = [];
  if (!existsSync4(dir)) {
    return files;
  }
  const entries = readdirSync3(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        files.push(...findFiles(join4(dir, entry.name), extensions, baseDir));
      }
    } else if (entry.isFile()) {
      const ext = entry.name.slice(entry.name.lastIndexOf("."));
      if (extensions.has(ext)) {
        files.push(relative(baseDir, join4(dir, entry.name)).replace(/\\/g, "/"));
      }
    }
  }
  return files;
}
function getOrCreateSignalFlow(signalMap, signalName) {
  let flow = signalMap.get(signalName);
  if (!flow) {
    flow = { signal: signalName, emitters: [], handlers: [] };
    signalMap.set(signalName, flow);
  }
  return flow;
}
function buildSignalFlows(scripts, scenes) {
  const signalMap = /* @__PURE__ */ new Map();
  for (const script of scripts) {
    for (const sig of script.signals) {
      getOrCreateSignalFlow(signalMap, sig.name).emitters.push(script.path);
    }
    for (const emission of script.emitsSignals) {
      const flow = getOrCreateSignalFlow(signalMap, emission.signal);
      if (!flow.emitters.includes(script.path)) {
        flow.emitters.push(script.path);
      }
    }
    for (const conn of script.connectsSignals) {
      getOrCreateSignalFlow(signalMap, conn.signal).handlers.push({
        script: script.path,
        method: conn.handler
      });
    }
  }
  for (const scene of scenes) {
    for (const conn of scene.signalConnections) {
      const targetScript = scene.attachedScript || scene.path;
      getOrCreateSignalFlow(signalMap, conn.signal).handlers.push({
        script: targetScript,
        method: conn.method
      });
    }
  }
  return Array.from(signalMap.values()).filter(
    (flow) => flow.emitters.length > 0 || flow.handlers.length > 0
  );
}
function parseAutoloads(projectPath, scripts) {
  const projectGodotPath = join4(projectPath, "project.godot");
  if (!existsSync4(projectGodotPath)) {
    console.warn("[CodeIntelligence] project.godot not found");
    return [];
  }
  const content = readFileSync4(projectGodotPath, "utf-8");
  const autoloads = [];
  const autoloadMatch = content.match(/\[autoload\]([\s\S]*?)(?=\n\[|$)/);
  if (!autoloadMatch) {
    return [];
  }
  const autoloadSection = autoloadMatch[1];
  const lineRegex = /^(\w+)="(\*)?res:\/\/([^"]+)"$/gm;
  let match;
  while ((match = lineRegex.exec(autoloadSection)) !== null) {
    const name = match[1];
    const enabled = match[2] === "*";
    const relativePath = match[3];
    const resPath = `res://${relativePath}`;
    const scriptIndex = scripts.find(
      (s) => s.path === relativePath || s.path === relativePath.replace(/\//g, "\\")
    );
    autoloads.push({
      name,
      path: resPath,
      enabled,
      methods: scriptIndex?.functions.filter((f) => !f.isPrivate) ?? [],
      signals: scriptIndex?.signals ?? [],
      exports: scriptIndex?.exports ?? []
    });
  }
  return autoloads;
}
function indexProject(projectPath, templateId) {
  console.error(`[CodeIntelligence] Indexing project: ${projectPath}`);
  const scriptFiles = findFiles(projectPath, SCRIPT_EXTENSIONS, projectPath);
  const sceneFiles = findFiles(projectPath, SCENE_EXTENSIONS, projectPath);
  console.error(`[CodeIntelligence] Found ${scriptFiles.length} scripts, ${sceneFiles.length} scenes`);
  const scripts = [];
  for (const file of scriptFiles) {
    try {
      const fullPath = join4(projectPath, file);
      const content = readFileSync4(fullPath, "utf-8");
      const stat = statSync(fullPath);
      scripts.push(parseGdScriptAST(content, file, stat.mtimeMs));
    } catch (err) {
      console.warn(`[CodeIntelligence] Failed to parse ${file}:`, err);
    }
  }
  const scenes = [];
  for (const file of sceneFiles) {
    try {
      const fullPath = join4(projectPath, file);
      const content = readFileSync4(fullPath, "utf-8");
      const stat = statSync(fullPath);
      scenes.push(parseScene(content, file, stat.mtimeMs));
    } catch (err) {
      console.warn(`[CodeIntelligence] Failed to parse ${file}:`, err);
    }
  }
  const signalFlows = buildSignalFlows(scripts, scenes);
  const autoloads = parseAutoloads(projectPath, scripts);
  const summary = {
    totalScripts: scripts.length,
    totalScenes: scenes.length,
    totalFunctions: scripts.reduce((acc, s) => acc + s.functions.length, 0),
    totalSignals: scripts.reduce((acc, s) => acc + s.signals.length, 0),
    totalExports: scripts.reduce((acc, s) => acc + s.exports.length, 0),
    totalAutoloads: autoloads.length
  };
  console.error(`[CodeIntelligence] Index complete:`, summary);
  if (autoloads.length > 0) {
    console.error(`[CodeIntelligence] Autoloads found: ${autoloads.map((a) => a.name).join(", ")}`);
  }
  return {
    version: INDEX_VERSION,
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    templateId,
    summary,
    scripts,
    scenes,
    signalFlows,
    autoloads
  };
}

// _deps/code-intelligence/dependency-graph.ts
function buildDependencyGraph(index) {
  const edges = [];
  const addEdge = (edge) => edges.push(edge);
  for (const script of index.scripts) {
    if (script.extends) {
      addEdge({ from: script.path, to: script.extends, type: "extends", weight: 1 });
    }
    for (const preload of script.preloads) {
      addEdge({ from: script.path, to: preload, type: "preloads", weight: 1 });
    }
    for (const emission of script.emitsSignals) {
      addEdge({
        from: script.path,
        to: `signal:${emission.signal}`,
        type: "signal_emits",
        line: emission.line,
        weight: 1
      });
    }
    for (const connection of script.connectsSignals) {
      addEdge({
        from: `signal:${connection.signal}`,
        to: `${script.path}:${connection.handler}`,
        type: "signal_handles",
        line: connection.line,
        weight: 1
      });
    }
    for (const nodeAccess of script.nodeAccesses) {
      addEdge({ from: script.path, to: `node:${nodeAccess}`, type: "accesses_node", weight: 1.5 });
    }
  }
  for (const scene of index.scenes) {
    for (const connection of scene.signalConnections) {
      addEdge({ from: scene.path, to: `signal:${connection.signal}`, type: "signal_emits", weight: 1 });
      const targetScript = scene.attachedScript || scene.path;
      addEdge({
        from: `signal:${connection.signal}`,
        to: `${targetScript}:${connection.method}`,
        type: "signal_handles",
        weight: 1
      });
    }
    for (const instancedScene of scene.instancedScenes) {
      addEdge({ from: scene.path, to: instancedScene, type: "instantiates", weight: 1 });
    }
  }
  const edgeExists = (from, to, type) => edges.some((e) => e.from === from && e.to === to && e.type === type);
  for (const flow of index.signalFlows) {
    const signalNode = `signal:${flow.signal}`;
    for (const emitter of flow.emitters) {
      if (!edgeExists(emitter, signalNode, "signal_emits")) {
        addEdge({ from: emitter, to: signalNode, type: "signal_emits", weight: 1.2 });
      }
    }
    for (const handler of flow.handlers) {
      const handlerNode = `${handler.script}:${handler.method}`;
      if (!edgeExists(signalNode, handlerNode, "signal_handles")) {
        addEdge({ from: signalNode, to: handlerNode, type: "signal_handles", weight: 1.2 });
      }
    }
  }
  return edges;
}
function bfsTraverse(edges, start, maxHops, getNeighbors) {
  const affected = [];
  const visited = /* @__PURE__ */ new Set([start]);
  const queue = [];
  for (const edge of edges) {
    const neighbor = getNeighbors(edge, start);
    if (neighbor && !visited.has(neighbor.node)) {
      visited.add(neighbor.node);
      queue.push({ node: neighbor.node, hops: 1, path: [start, neighbor.node], type: neighbor.type });
    }
  }
  while (queue.length > 0) {
    const current = queue.shift();
    affected.push({ node: current.node, hops: current.hops, path: current.path, type: current.type });
    if (current.hops < maxHops) {
      for (const edge of edges) {
        const neighbor = getNeighbors(edge, current.node);
        if (neighbor && !visited.has(neighbor.node)) {
          visited.add(neighbor.node);
          queue.push({
            node: neighbor.node,
            hops: current.hops + 1,
            path: [...current.path, neighbor.node],
            type: neighbor.type
          });
        }
      }
    }
  }
  return affected;
}
function traceDependencies(edges, origin, maxHops = 3) {
  const affected = bfsTraverse(
    edges,
    origin,
    maxHops,
    (edge, node) => edge.from === node ? { node: edge.to, type: edge.type } : null
  );
  return { origin, affected, totalAffected: affected.length };
}
function traceDependenciesReverse(edges, target, maxHops = 3) {
  const affected = bfsTraverse(
    edges,
    target,
    maxHops,
    (edge, node) => edge.to === node ? { node: edge.from, type: edge.type } : null
  );
  return { origin: target, affected, totalAffected: affected.length };
}
function getImpactAnalysis(index, target, maxHops = 3) {
  const edges = buildDependencyGraph(index);
  const forwardTrace = traceDependencies(edges, target, maxHops);
  const backwardTrace = traceDependenciesReverse(edges, target, maxHops);
  const directImpact = forwardTrace.affected.filter((a) => a.hops === 1).map((a) => a.node);
  const indirectImpact = forwardTrace.affected.filter((a) => a.hops > 1).map((a) => a.node);
  const allTraceNodes = /* @__PURE__ */ new Set([
    ...forwardTrace.affected.map((a) => a.node),
    ...backwardTrace.affected.map((a) => a.node)
  ]);
  const signalChains = index.signalFlows.filter(
    (flow) => flow.emitters.includes(target) || flow.handlers.some((h) => h.script === target || `${h.script}:${h.method}` === target) || allTraceNodes.has(`signal:${flow.signal}`)
  ).map((flow) => ({
    signal: flow.signal,
    emitters: flow.emitters,
    handlers: flow.handlers.map((h) => `${h.script}:${h.method}`)
  }));
  return {
    target,
    directImpact,
    indirectImpact,
    signalChains,
    summary: generateImpactSummary(target, directImpact, indirectImpact, signalChains, backwardTrace),
    forwardTrace,
    backwardTrace
  };
}
function generateImpactSummary(target, directImpact, indirectImpact, signalChains, backwardTrace) {
  const lines = [`Impact Analysis for: ${target}`, ""];
  const addSection = (title, items, limit) => {
    if (items.length === 0) return;
    lines.push(`${title} (${items.length}):`);
    items.slice(0, limit).forEach((item) => lines.push(`  - ${item}`));
    if (items.length > limit) lines.push(`  ... and ${items.length - limit} more`);
    lines.push("");
  };
  addSection("Direct Impact", directImpact, 5);
  addSection("Indirect Impact", indirectImpact, 3);
  if (signalChains.length > 0) {
    lines.push(`Signal Chains (${signalChains.length}):`);
    signalChains.slice(0, 3).forEach(
      (chain) => lines.push(`  - ${chain.signal}: ${chain.emitters.length} emitters -> ${chain.handlers.length} handlers`)
    );
    if (signalChains.length > 3) lines.push(`  ... and ${signalChains.length - 3} more`);
    lines.push("");
  }
  if (backwardTrace.totalAffected > 0) {
    lines.push(`Dependents (${backwardTrace.totalAffected}):`);
    backwardTrace.affected.slice(0, 3).forEach(
      (dep) => lines.push(`  - ${dep.node} (${dep.hops} hop${dep.hops > 1 ? "s" : ""} away)`)
    );
    if (backwardTrace.totalAffected > 3) lines.push(`  ... and ${backwardTrace.totalAffected - 3} more`);
  }
  const totalImpact = directImpact.length + indirectImpact.length;
  lines.push("");
  lines.push(
    totalImpact === 0 && backwardTrace.totalAffected === 0 ? "This element appears to be isolated with no dependencies." : `Total: ${totalImpact} affected element${totalImpact !== 1 ? "s" : ""}, ${backwardTrace.totalAffected} dependent${backwardTrace.totalAffected !== 1 ? "s" : ""}.`
  );
  return lines.join("\n");
}
function findAffectedBySignal(index, signalName) {
  const flow = index.signalFlows.find((f) => f.signal === signalName);
  if (!flow) return { emitters: [], handlers: [] };
  return {
    emitters: index.scripts.filter((s) => flow.emitters.includes(s.path)),
    handlers: index.scripts.filter((s) => flow.handlers.some((h) => h.script === s.path))
  };
}

// validation-service.ts
import * as fs4 from "node:fs";
import { fileURLToPath as fileURLToPath5 } from "node:url";

// ../../scripts/lib/gdscript-rules.mjs
import { dirname as dirname2, join as join5 } from "node:path";

// ../../scripts/lib/gdscript-comments.mjs
var STRING_OR_COMMENT = /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|#.*/g;
var stripGdComments = (code) => code.replace(STRING_OR_COMMENT, (m) => m.startsWith("#") ? "" : m);

// ../../scripts/lib/gdscript-rules.mjs
var RULES_REL = join5(
  ".playdreams",
  "mcp-servers/godot-game-engineering/resources",
  "validation-rules.json"
);
var CLASS_NAME_RULE = "gdscript/class-name-autoload";
var LOAD_RULE = "security/resource-load-variable";
var compiled = /* @__PURE__ */ new WeakMap();
function regexFor(rule) {
  if (compiled.has(rule)) return compiled.get(rule);
  let re = null;
  try {
    re = new RegExp(rule.wrong_pattern, "m");
  } catch {
    re = null;
  }
  compiled.set(rule, re);
  return re;
}
function appliesForTargets(rule, targets) {
  if (rule.scope !== "web") return true;
  if (!Array.isArray(targets) || targets.length === 0) return true;
  return targets.includes("web");
}
var normPath = (p) => `/${p.replace(/\\/g, "/").toLowerCase()}`;
function appliesForPath(rule, path8) {
  if (rule.path_pattern && rule.id !== CLASS_NAME_RULE) {
    if (!path8 || !normPath(path8).includes(rule.path_pattern.toLowerCase())) return false;
  }
  if (rule.exclude_path_pattern && path8) {
    if (normPath(path8).includes(rule.exclude_path_pattern.toLowerCase())) return false;
  }
  return true;
}
var CONST_STRING_RE = /^\s*const\s+([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?:?=\s*["']/;
var LOAD_ARG_WHOLE_RE = /(?:ResourceLoader\.load|\bload)\s*\(\s*([A-Za-z_]\w*)\s*[),]/;
var ALLOW_RE = /#\s*validate-allow:\s*([^#\r\n]+)/;
var CLASS_NAME_RE = /^\s*class_name\s+(\w+)/;
function collectAcks(code) {
  const header = /* @__PURE__ */ new Set();
  const lines = /* @__PURE__ */ new Map();
  let inHeader = true;
  const raw = code.split("\n");
  for (let i = 0; i < raw.length; i++) {
    const trimmed = raw[i].trim();
    if (inHeader && trimmed !== "" && !trimmed.startsWith("#")) inHeader = false;
    const m = ALLOW_RE.exec(raw[i]);
    const found = m ? m[1].split(/[\s,]+/).filter((id) => id.length > 0) : [];
    if (found.length === 0) continue;
    if (inHeader) for (const id of found) header.add(id);
    else lines.set(i, new Set(found));
  }
  return { header, lines };
}
function checkGdscript(code, { rules, path: path8, targets, autoloads, ignoreAcks = false } = {}) {
  const list = Array.isArray(rules) ? rules : Array.isArray(rules?.rules) ? rules.rules : [];
  const src = typeof code === "string" ? code : "";
  const lines = stripGdComments(src).split("\n");
  const constNames = /* @__PURE__ */ new Set();
  for (const line of lines) {
    const m = CONST_STRING_RE.exec(line);
    if (m) constNames.add(m[1]);
  }
  const acks = ignoreAcks ? { header: /* @__PURE__ */ new Set(), lines: /* @__PURE__ */ new Map() } : collectAcks(src);
  const lineAcked = (id, i) => acks.lines.get(i)?.has(id) ?? false;
  const known = autoloads == null ? null : new Set(autoloads);
  const findings = [];
  const push = (rule, line, message, extra) => findings.push({
    ruleId: rule.id,
    severity: rule.severity,
    line,
    message,
    fix: rule.correct_example,
    ...extra
  });
  for (const rule of list) {
    const re = regexFor(rule);
    if (!re) continue;
    if (!appliesForTargets(rule, targets)) continue;
    if (!appliesForPath(rule, path8)) continue;
    if (acks.header.has(rule.id)) continue;
    if (rule.threshold) {
      let count = 0;
      let last = 0;
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i]) && !lineAcked(rule.id, i)) {
          count++;
          last = i + 1;
        }
      }
      if (count > rule.threshold)
        push(rule, last, `${rule.name} (${count} occurrences, threshold: ${rule.threshold})`);
      continue;
    }
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i]) || lineAcked(rule.id, i)) continue;
      if (rule.id === LOAD_RULE) {
        const arg = LOAD_ARG_WHOLE_RE.exec(lines[i]);
        if (arg && constNames.has(arg[1])) continue;
      }
      if (rule.id === CLASS_NAME_RULE) {
        const name = CLASS_NAME_RE.exec(lines[i])?.[1];
        if (!name) continue;
        if (known === null) {
          findings.push({
            ruleId: rule.id,
            severity: "warning",
            line: i + 1,
            message: `cannot check \`class_name ${name}\` against autoloads: project.godot not found`,
            fix: rule.correct_example,
            unresolved: true
          });
        } else if (known.has(name)) {
          push(rule, i + 1, rule.name);
        }
        continue;
      }
      push(rule, i + 1, rule.name);
    }
  }
  return { findings };
}
function parseAutoloads2(text) {
  const names = [];
  let inSection = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inSection = line === "[autoload]";
      continue;
    }
    if (!inSection || line === "" || line.startsWith(";")) continue;
    const m = /^([A-Za-z_]\w*)\s*=/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

// validation-service.ts
var MAX_GD_BYTES = 8 * 1024 * 1024;
var RULES_PATH = fileURLToPath5(
  new URL("./resources/validation-rules.json", new URL("../validation-service.ts", import.meta.url).href)
);
var rulesCache = null;
function loadRules() {
  if (rulesCache) {
    return rulesCache;
  }
  const rules = JSON.parse(fs4.readFileSync(RULES_PATH, "utf-8"));
  rulesCache = rules;
  console.error(`[GodotEng] Loaded ${rules.rules.length} validation rules`);
  return rules;
}
function validateGdscript(code, filePath, options) {
  const rules = loadRules();
  const byId = new Map(rules.rules.map((r) => [r.id, r]));
  const autoloads = options?.autoloads == null ? null : [...options.autoloads];
  const { findings } = checkGdscript(code, {
    rules: rules.rules,
    path: filePath,
    targets: options?.targets,
    autoloads
  });
  const issues = findings.map((f) => ({
    rule_id: f.ruleId,
    severity: f.severity,
    line: f.line,
    message: f.message,
    wrong: byId.get(f.ruleId)?.wrong_example ?? "",
    correct: byId.get(f.ruleId)?.correct_example ?? ""
  }));
  const errorsCount = issues.filter((i) => i.severity === "error").length;
  return {
    valid: errorsCount === 0,
    issues,
    errors_count: errorsCount,
    warnings_count: issues.length - errorsCount
  };
}

// _deps/godot/config.ts
import { existsSync as existsSync5, readFileSync as readFileSync6, readdirSync as readdirSync4, statSync as statSync3 } from "node:fs";
import path5 from "node:path";
var NO_EXECUTABLE_ERROR = "No Godot executable found (GODOT_BIN unset, no Godot_v*-stable build in tools/godot/). Install the latest Godot release and set GODOT_BIN in .env, or put the build in tools/godot/.";
var DEFAULT_BUILD_TIMEOUT = 5 * 60 * 1e3;
function isWindows() {
  return process.platform === "win32";
}
var BIN_RE = /^Godot_v(\d+)\.(\d+)(?:\.(\d+))?-stable(?:_.*)?$/;
var TEMPLATES_RE = /^(\d+)\.(\d+)(?:\.(\d+))?\.stable$/;
function parseGodotBuildName(name) {
  const bin = BIN_RE.exec(name);
  const m = bin ?? TEMPLATES_RE.exec(name);
  if (!m) return null;
  const [major, minor, patch] = [m[1], m[2], m[3]];
  return {
    full: `${major}.${minor}${patch === void 0 ? "" : `.${patch}`}.stable`,
    majorMinor: `${major}.${minor}`,
    nums: [Number(major), Number(minor), patch === void 0 ? 0 : Number(patch)],
    console: bin !== null && /_console(\.exe)?$/i.test(name)
  };
}
function compareNums(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
function pickGodotBuild(names, preferMinor) {
  const parsed = names.map((name) => ({ name, build: parseGodotBuildName(name) })).filter((e) => e.build !== null);
  if (parsed.length === 0) return null;
  const preferred = parsed.filter((e) => e.build.majorMinor === preferMinor);
  const pool = preferred.length > 0 ? preferred : parsed;
  let best = pool[0];
  for (const e of pool.slice(1)) {
    const d = compareNums(e.build.nums, best.build.nums);
    if (d > 0 || d === 0 && best.build.console && !e.build.console) best = e;
  }
  return best.name;
}
function projectGodotMinor(rootDir) {
  let text;
  try {
    text = readFileSync6(path5.join(rootDir, "project.godot"), "utf8");
  } catch {
    return null;
  }
  const features = /^\s*config\/features\s*=\s*PackedStringArray\(([^)]*)\)/m.exec(text);
  if (!features) return null;
  const token = /"(\d+\.\d+)"/.exec(features[1]);
  return token ? token[1] : null;
}
function listDir(dir) {
  try {
    return readdirSync4(dir);
  } catch {
    return [];
  }
}
function isFile(p) {
  try {
    return statSync3(p).isFile();
  } catch {
    return false;
  }
}
function isRunnableBuildName(name) {
  if (!/^Godot_v.*-stable/.test(name) || /\.(zip|tpz)$/i.test(name)) return false;
  return isWindows() ? /\.exe$/i.test(name) : !/\.exe$/i.test(name);
}
function findGodotExecutable() {
  const rootDir = process.cwd();
  for (const key of ["GODOT_BIN", "GODOT_EDITOR_PATH"]) {
    const configured = process.env[key];
    if (configured && existsSync5(configured)) {
      console.error(`[GODOT] Found executable from ${key}: ${configured}`);
      return configured;
    }
  }
  const toolsDir = path5.join(rootDir, "tools", "godot");
  const builds = listDir(toolsDir).filter(
    (name) => isRunnableBuildName(name) && isFile(path5.join(toolsDir, name))
  );
  const picked = pickGodotBuild(builds, projectGodotMinor(rootDir));
  if (picked) {
    const execPath = path5.join(toolsDir, picked);
    console.error(`[GODOT] Found executable at: ${execPath}`);
    return execPath;
  }
  for (const name of isWindows() ? ["godot.exe", "godot"] : ["godot"]) {
    const execPath = path5.join(toolsDir, name);
    if (existsSync5(execPath)) {
      console.error(`[GODOT] Found executable at: ${execPath}`);
      return execPath;
    }
  }
  console.warn("[GODOT] No Godot executable found");
  return null;
}
function validateGodotExecutable(execPath) {
  const errors = [];
  const warnings = [];
  if (execPath === null) {
    errors.push(NO_EXECUTABLE_ERROR);
  } else if (!existsSync5(execPath)) {
    errors.push(`Godot executable not found at: ${execPath}`);
    errors.push(NO_EXECUTABLE_ERROR);
  }
  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}

// _deps/godot/build-analyzer/solution-matcher.ts
import { promises as fs5 } from "node:fs";
import path6 from "node:path";
import { fileURLToPath as fileURLToPath6 } from "node:url";

// _deps/godot/build-analyzer/types.ts
var CONFIDENCE_THRESHOLD = 0.6;
var MIN_DISPLAY_CONFIDENCE = 0.3;
var SUCCESS_RATE_BOOST = 1.2;
var DEFAULT_ANALYZER_CONFIG = {
  knowledgeBasePath: "resources/build-error-knowledge",
  confidenceThreshold: CONFIDENCE_THRESHOLD,
  minDisplayConfidence: MIN_DISPLAY_CONFIDENCE,
  maxSolutions: 5,
  applySuccessBoosts: true,
  errorContextLines: 3
};

// _deps/godot/build-analyzer/solution-matcher.ts
var WEIGHT_PATTERN = 0.4;
var WEIGHT_KEYWORD = 0.3;
var WEIGHT_CONTEXT = 0.2;
var WEIGHT_SUCCESS = 0.1;
var MIN_ATTEMPTS_FOR_BOOST = 3;
var SUCCESS_RATE_THRESHOLD = 0.7;
var cache = {
  searchIndex: null,
  solutionFiles: /* @__PURE__ */ new Map(),
  lastLoadTime: 0
};
var CACHE_TTL = 5 * 60 * 1e3;
function getKnowledgeBasePath() {
  const here = path6.dirname(fileURLToPath6(new URL("../_deps/godot/build-analyzer/solution-matcher.ts", import.meta.url).href));
  return path6.resolve(here, "..", "..", "..", DEFAULT_ANALYZER_CONFIG.knowledgeBasePath);
}
function isCacheValid() {
  if (!cache.searchIndex) return false;
  return Date.now() - cache.lastLoadTime < CACHE_TTL;
}
async function getSearchIndex() {
  if (isCacheValid() && cache.searchIndex) {
    return cache.searchIndex;
  }
  const indexPath = path6.join(getKnowledgeBasePath(), "search_index.json");
  try {
    const content = await fs5.readFile(indexPath, "utf-8");
    cache.searchIndex = JSON.parse(content);
    cache.lastLoadTime = Date.now();
    return cache.searchIndex;
  } catch (error) {
    console.error("[BUILD-ANALYZER] Failed to load search index:", error);
    return [];
  }
}
async function getSolutionFile(solutionPath) {
  if (cache.solutionFiles.has(solutionPath)) {
    return cache.solutionFiles.get(solutionPath);
  }
  const fullPath = path6.join(getKnowledgeBasePath(), "errors", solutionPath);
  try {
    const content = await fs5.readFile(fullPath, "utf-8");
    const parsed = parseSolutionMarkdown(content);
    cache.solutionFiles.set(solutionPath, parsed);
    return parsed;
  } catch (error) {
    console.error(
      `[BUILD-ANALYZER] Failed to load solution file ${solutionPath}:`,
      error
    );
    return null;
  }
}
function parseSolutionMarkdown(content) {
  const lines = content.split("\n");
  const result = {
    title: "",
    description: "",
    steps: [],
    claudeHints: [],
    preventionTips: [],
    relatedErrors: [],
    keywords: []
  };
  let currentSection = "";
  let currentSolution = null;
  let inCodeBlock = false;
  for (const line of lines) {
    if (line.startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;
    if (line.startsWith("# ") && !result.title) {
      result.title = line.substring(2).trim();
      continue;
    }
    if (line.startsWith("## ")) {
      currentSection = line.substring(3).trim().toLowerCase();
      continue;
    }
    if (line.startsWith("### Solution")) {
      if (currentSolution) {
        result.steps.push(currentSolution);
      }
      currentSolution = {
        title: line.substring(4).trim(),
        description: ""
      };
      continue;
    }
    if (currentSection === "description" && line.trim()) {
      result.description += (result.description ? " " : "") + line.trim();
    }
    if (line.startsWith("**Applicable when**:") && currentSolution) {
      currentSolution.applicableWhen = line.substring(20).trim();
    }
    if (currentSection.includes("solution") && currentSolution && line.match(/^\d+\./)) {
      currentSolution.description += (currentSolution.description ? "\n" : "") + line.trim();
    }
    if (line.includes("Claude prompt hint") || line.includes("**Claude prompt hint**:")) {
      const nextLineIndex = lines.indexOf(line) + 1;
      if (nextLineIndex < lines.length) {
        const hintLine = lines[nextLineIndex];
        if (hintLine.startsWith('"') || hintLine.startsWith('"')) {
          result.claudeHints.push(hintLine.replace(/^["']|["']$/g, "").trim());
        }
      }
    }
    if (currentSection === "prevention tips" && line.startsWith("-")) {
      result.preventionTips.push(line.substring(1).trim());
    }
    if (currentSection === "related errors" && line.startsWith("-")) {
      result.relatedErrors.push(line.substring(1).trim());
    }
    if (line.startsWith("- **Keywords**:")) {
      const keywords = line.substring(15).trim().split(",").map((k) => k.trim());
      result.keywords.push(...keywords);
    }
  }
  if (currentSolution) {
    result.steps.push(currentSolution);
  }
  return result;
}
function calculatePatternScore(error, entry) {
  const message = error.message.toLowerCase();
  const rawOutput = error.rawOutput.join(" ").toLowerCase();
  let matchCount = 0;
  const totalPatterns = entry.patterns.length;
  for (const pattern of entry.patterns) {
    try {
      const regex = new RegExp(pattern, "i");
      if (regex.test(message) || regex.test(rawOutput)) {
        matchCount++;
      }
    } catch {
      const lowerPattern = pattern.toLowerCase();
      if (message.includes(lowerPattern) || rawOutput.includes(lowerPattern)) {
        matchCount++;
      }
    }
  }
  const rawScore = totalPatterns > 0 ? matchCount / totalPatterns : 0;
  return Math.min(1, rawScore * entry.confidenceWeight);
}
function calculateKeywordScore(error, entry) {
  const errorText = `${error.message} ${error.rawOutput.join(" ")} ${error.errorType}`.toLowerCase();
  let matchCount = 0;
  for (const keyword of entry.keywords) {
    if (errorText.includes(keyword.toLowerCase())) {
      matchCount++;
    }
  }
  return entry.keywords.length > 0 ? matchCount / entry.keywords.length : 0;
}
function calculateContextScore(error, entry) {
  let score = 0;
  if (error.category === entry.category) {
    score += 0.5;
  }
  if (error.errorType === entry.errorType) {
    score += 0.4;
  }
  const errorText = error.message.toLowerCase();
  for (const cause of entry.commonCauses) {
    if (errorText.includes(cause.toLowerCase())) {
      score += 0.1;
      break;
    }
  }
  return Math.min(1, score);
}
function calculateSuccessScore(entry) {
  if (entry.attemptCount < MIN_ATTEMPTS_FOR_BOOST) {
    return 0.5;
  }
  const successRate = entry.successCount / entry.attemptCount;
  return successRate;
}
function applySuccessBoost(confidence, entry, applyBoost) {
  if (!applyBoost) return confidence;
  if (entry.attemptCount >= MIN_ATTEMPTS_FOR_BOOST) {
    const successRate = entry.successCount / entry.attemptCount;
    if (successRate >= SUCCESS_RATE_THRESHOLD) {
      return Math.min(1, confidence * SUCCESS_RATE_BOOST);
    }
  }
  return confidence;
}
function calculateConfidence(error, entry, shouldApplyBoost) {
  const patternScore = calculatePatternScore(error, entry);
  const keywordScore = calculateKeywordScore(error, entry);
  const contextScore = calculateContextScore(error, entry);
  const successScore = calculateSuccessScore(entry);
  let confidence = patternScore * WEIGHT_PATTERN + keywordScore * WEIGHT_KEYWORD + contextScore * WEIGHT_CONTEXT + successScore * WEIGHT_SUCCESS;
  if (shouldApplyBoost) {
    confidence = applySuccessBoost(confidence, entry, shouldApplyBoost);
  }
  return confidence;
}
async function matchSolutions(errors, options = {}) {
  const {
    limit = DEFAULT_ANALYZER_CONFIG.maxSolutions,
    minConfidence = MIN_DISPLAY_CONFIDENCE,
    applySuccessBoost: applyBoost = DEFAULT_ANALYZER_CONFIG.applySuccessBoosts
  } = options;
  if (errors.length === 0) {
    return [];
  }
  const searchIndex = await getSearchIndex();
  if (searchIndex.length === 0) {
    console.warn("[BUILD-ANALYZER] Search index is empty");
    return [];
  }
  const matchMap = /* @__PURE__ */ new Map();
  for (const error of errors) {
    for (const entry of searchIndex) {
      const confidence = calculateConfidence(error, entry, applyBoost);
      if (confidence < minConfidence) continue;
      const existing = matchMap.get(entry.id);
      if (!existing || confidence > existing.confidence) {
        matchMap.set(entry.id, { confidence, error, entry });
      }
    }
  }
  const solutions = [];
  for (const [solutionId, match] of matchMap) {
    const solutionFile = await getSolutionFile(match.entry.solutionFile);
    let claudeHint = null;
    if (solutionFile && solutionFile.claudeHints.length > 0) {
      claudeHint = solutionFile.claudeHints[0].replace("{file}", match.error.file || "the file").replace("{line}", match.error.line?.toString() || "the line").replace("{error_message}", match.error.message);
    }
    const successRate = match.entry.attemptCount >= MIN_ATTEMPTS_FOR_BOOST ? match.entry.successCount / match.entry.attemptCount : null;
    solutions.push({
      solutionId,
      title: solutionFile?.title || match.entry.name,
      category: match.entry.category,
      confidence: match.confidence,
      steps: solutionFile?.steps || [],
      claudeHint,
      applicableWhen: solutionFile?.steps[0]?.applicableWhen || null,
      description: solutionFile?.description || "",
      preventionTips: solutionFile?.preventionTips || [],
      relatedErrors: solutionFile?.relatedErrors || match.entry.commonCauses,
      solutionFile: match.entry.solutionFile,
      eligibleForInjection: match.confidence >= CONFIDENCE_THRESHOLD,
      successRate
    });
  }
  solutions.sort((a, b) => b.confidence - a.confidence);
  return solutions.slice(0, limit);
}

// actions/analysis-actions.ts
async function handleGetProjectIndex(args) {
  try {
    const a = args;
    if (!a.project_path) return actionError2("Missing required parameter: project_path");
    await ensureParserReady();
    const index = indexProject(a.project_path);
    return actionSuccess2({
      summary: index.summary,
      scriptsCount: index.scripts.length,
      scenesCount: index.scenes.length,
      autoloads: index.autoloads,
      signalFlows: index.signalFlows
    });
  } catch (error) {
    return actionError2(error instanceof Error ? error.message : String(error));
  }
}
async function findGdFiles(dir) {
  const results = [];
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".gd")) {
      const parent = entry.parentPath ?? dir;
      results.push(path7.join(parent, entry.name));
    }
  }
  return results;
}
function runHeadlessValidation(projectPath) {
  return new Promise((resolve2) => {
    const godot = findGodotExecutable();
    if (godot === null) {
      resolve2({ errors: validateGodotExecutable(null).errors, warnings: [] });
      return;
    }
    execFile(godot, ["--headless", "--path", projectPath, "--quit"], { timeout: 3e4 }, (_err, stdout, stderr) => {
      const combined = `${stdout}
${stderr}`;
      const lines = combined.split(/\r?\n/);
      const errors = lines.filter((l) => /ERROR:/i.test(l));
      const warnings = lines.filter((l) => /WARNING:/i.test(l));
      resolve2({ errors, warnings });
    });
  });
}
async function handleValidateProject(args) {
  try {
    const a = args;
    if (!a.project_path) return actionError2("Missing required parameter: project_path");
    const projectPath = a.project_path;
    const includeHeadless = a.include_headless ?? false;
    const gdFiles = await findGdFiles(projectPath);
    let autoloads = null;
    try {
      autoloads = parseAutoloads2(await readFile3(path7.join(projectPath, "project.godot"), "utf-8"));
    } catch {
      autoloads = null;
    }
    const gdscriptIssues = [];
    let allValid = true;
    for (const filePath of gdFiles) {
      const code = await readFile3(filePath, "utf-8");
      const relative2 = path7.relative(projectPath, filePath);
      const result = validateGdscript(code, relative2, { autoloads });
      if (!result.valid) allValid = false;
      if (result.issues.length > 0) {
        gdscriptIssues.push({ file: relative2, issues: result.issues });
      }
    }
    let headlessErrors = [];
    let headlessWarnings = [];
    if (includeHeadless) {
      const headless = await runHeadlessValidation(projectPath);
      headlessErrors = headless.errors;
      headlessWarnings = headless.warnings;
      if (headlessErrors.length > 0) allValid = false;
    }
    return actionSuccess2({
      valid: allValid,
      gdscript_issues: gdscriptIssues,
      headless_errors: headlessErrors,
      headless_warnings: headlessWarnings,
      files_checked: gdFiles.length
    });
  } catch (error) {
    return actionError2(error instanceof Error ? error.message : String(error));
  }
}
async function handleGetDependencyGraph(args) {
  try {
    const a = args;
    if (!a.project_path)
      return actionError2("Missing required parameter: project_path");
    const projectPath = a.project_path;
    const target = a.target;
    const maxHops = Math.min(Number(a.max_hops) || 3, 5);
    await ensureParserReady();
    const index = indexProject(projectPath);
    if (target) {
      const impact = getImpactAnalysis(index, target, maxHops);
      return actionSuccess2({
        target: impact.target,
        directImpact: impact.directImpact,
        indirectImpact: impact.indirectImpact,
        signalChains: impact.signalChains,
        summary: impact.summary
      });
    }
    const edges = buildDependencyGraph(index);
    const edgesByType = {};
    for (const edge of edges) {
      edgesByType[edge.type] = (edgesByType[edge.type] || 0) + 1;
    }
    return actionSuccess2({
      totalEdges: edges.length,
      edgesByType,
      scripts: index.scripts.length,
      scenes: index.scenes.length,
      signalFlows: index.signalFlows.length,
      hint: "Provide a 'target' parameter (script or scene path) for impact analysis of a specific file."
    });
  } catch (error) {
    return actionError2(error instanceof Error ? error.message : String(error));
  }
}
async function handleDiagnoseBuildError(args) {
  try {
    const a = args;
    if (!a.error_log)
      return actionError2("Missing required parameter: error_log");
    const errorLog = a.error_log;
    const buildType = a.build_type ?? "unknown";
    const projectPath = a.project_path;
    const lines = errorLog.split(/\r?\n/);
    const diagnostics = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const parseMatch = line.match(
        /^(?:res:\/\/)?(.+?\.gd):(\d+)\s*[-–]\s*(?:Parse Error|Error):\s*(.+)/i
      );
      if (parseMatch) {
        diagnostics.push({
          category: "gdscript_parse",
          severity: "error",
          file: parseMatch[1],
          line: Number(parseMatch[2]),
          message: parseMatch[3],
          suggestion: suggestGdscriptFix(parseMatch[3]),
          raw: line
        });
        continue;
      }
      const resourceMatch = line.match(
        /ERROR:.*(?:Failed to load|Resource not found|Cannot open).*?(res:\/\/[\w/.+-]+)/i
      );
      if (resourceMatch) {
        diagnostics.push({
          category: "resource_missing",
          severity: "error",
          file: resourceMatch[1].replace("res://", ""),
          message: line,
          suggestion: "Check that the resource path exists and has correct casing. Paths are case-sensitive on export."
        });
        continue;
      }
      if (/cyclic/i.test(line)) {
        diagnostics.push({
          category: "cyclic_dependency",
          severity: "error",
          message: line,
          suggestion: "Break the dependency cycle by using @onready, load() instead of preload(), or restructuring inheritance."
        });
        continue;
      }
      if (/threads?\s+(?:not\s+)?supported|SharedArrayBuffer/i.test(line) && (buildType === "export_web" || buildType === "unknown")) {
        diagnostics.push({
          category: "web_export",
          severity: "error",
          message: line,
          suggestion: "Use single-threaded export for web. In Export Presets, disable 'Thread Support'. Ensure COOP/COEP headers are set by the hosting server."
        });
        continue;
      }
      if (/module.*not found|GDExtension.*not.*supported/i.test(line)) {
        diagnostics.push({
          category: "web_export",
          severity: "error",
          message: line,
          suggestion: "GDExtensions are not supported in web exports. Provide a pure-GDScript fallback or remove the dependency."
        });
        continue;
      }
      if (/identifier.*not found|not declared/i.test(line)) {
        const fileMatch = line.match(/(?:res:\/\/)?(.+?\.gd)/);
        diagnostics.push({
          category: "gdscript_reference",
          severity: "error",
          file: fileMatch?.[1],
          message: line,
          suggestion: "Check autoload registration in project.godot, verify class_name declarations, and ensure the script is saved."
        });
        continue;
      }
      if (/inherits.*(?:non-?existent|not found)/i.test(line)) {
        diagnostics.push({
          category: "inheritance",
          severity: "error",
          message: line,
          suggestion: "The parent class or script is missing. Check that the base class file exists and has a class_name declaration."
        });
        continue;
      }
      if (/^(?:ERROR|SCRIPT ERROR):/i.test(line)) {
        diagnostics.push({
          category: "generic",
          severity: "error",
          message: line,
          suggestion: "Review the error context. Run validate_project with include_headless=true for deeper diagnostics."
        });
        continue;
      }
      if (/^WARNING:/i.test(line)) {
        diagnostics.push({
          category: "warning",
          severity: "warning",
          message: line,
          suggestion: "Warnings don't block builds but may cause runtime issues. Review and fix if related to the build failure."
        });
      }
    }
    let impactedFiles = [];
    if (projectPath) {
      try {
        const affectedScripts = [
          ...new Set(diagnostics.map((d) => d.file).filter(Boolean))
        ];
        if (affectedScripts.length > 0) {
          await ensureParserReady();
          const index = indexProject(projectPath);
          for (const script of affectedScripts.slice(0, 5)) {
            const impact = getImpactAnalysis(index, script, 2);
            impactedFiles.push(...impact.directImpact);
          }
          impactedFiles = [...new Set(impactedFiles)];
        }
      } catch {
      }
    }
    const errors = diagnostics.filter((d) => d.severity === "error");
    const warnings = diagnostics.filter((d) => d.severity === "warning");
    let curatedSolutions = [];
    try {
      const extracted = errors.map(toExtractedError);
      const matched = await matchSolutions(extracted);
      curatedSolutions = matched.map((s) => ({
        solutionId: s.solutionId,
        title: s.title,
        category: s.category,
        confidence: s.confidence,
        description: s.description,
        steps: s.steps,
        claudeHint: s.claudeHint,
        preventionTips: s.preventionTips,
        relatedErrors: s.relatedErrors,
        eligibleForInjection: s.eligibleForInjection,
        solutionFile: s.solutionFile
      }));
    } catch {
    }
    return actionSuccess2({
      build_type: buildType,
      total_errors: errors.length,
      total_warnings: warnings.length,
      diagnostics,
      impacted_files: impactedFiles,
      // Curated, explained solutions sourced from the bundled
      // build-error-knowledge base (empty if no high-confidence match).
      curated_solutions: curatedSolutions,
      knowledge_source: curatedSolutions.length > 0 ? "build-error-knowledge" : "regex-baseline",
      fix_order_hint: errors.length > 0 ? "Fix in dependency order: base classes and autoloads first, then scripts that depend on them." : "No errors found in the provided log."
    });
  } catch (error) {
    return actionError2(error instanceof Error ? error.message : String(error));
  }
}
function toTaxonomyCategory(diagnosticCategory) {
  switch (diagnosticCategory) {
    case "gdscript_parse":
    case "gdscript_reference":
    case "inheritance":
      return "gdscript";
    case "resource_missing":
      return "resource";
    case "web_export":
      return "export";
    case "cyclic_dependency":
      return "scene";
    default:
      return "unknown";
  }
}
function toExtractedError(d) {
  const rawOutput = d.raw && d.raw !== d.message ? [d.raw, d.message] : [d.message];
  return {
    category: toTaxonomyCategory(d.category),
    errorType: d.category,
    file: d.file ?? null,
    line: d.line ?? null,
    column: null,
    message: d.message,
    rawOutput,
    severity: "high",
    source: "stdout_pattern",
    matchedPatterns: []
  };
}
function suggestGdscriptFix(errorMsg) {
  const lower = errorMsg.toLowerCase();
  if (lower.includes('expected ":"'))
    return "Add a colon after the function parameter. Example: func foo(x: int):";
  if (lower.includes('expected "("'))
    return "Check function call syntax. Parentheses are required for function calls.";
  if (lower.includes("indentation"))
    return "Fix indentation. GDScript uses tab-based indentation. Mixing tabs and spaces causes parse errors.";
  if (lower.includes("await") && lower.includes("async"))
    return "Mark the function as returning a signal/coroutine, or remove the await keyword.";
  if (lower.includes("unexpected token"))
    return "Check for missing colons, parentheses, or incorrect syntax near this line.";
  if (lower.includes("type") && lower.includes("cannot"))
    return "Type mismatch. Check that the assigned value matches the declared type.";
  if (lower.includes("already declared"))
    return "A variable or function with this name already exists in scope. Rename one of them.";
  return "Review the error message and check GDScript syntax rules for the project's Godot version (4.6+).";
}
async function handleGetSignalFlow(args) {
  try {
    const a = args;
    if (!a.project_path)
      return actionError2("Missing required parameter: project_path");
    const projectPath = a.project_path;
    const signalName = a.signal_name;
    await ensureParserReady();
    const index = indexProject(projectPath);
    if (signalName) {
      const affected = findAffectedBySignal(index, signalName);
      const flow = index.signalFlows.find((f) => f.signal === signalName);
      return actionSuccess2({
        signal: signalName,
        found: !!flow,
        emitters: flow?.emitters ?? [],
        handlers: flow?.handlers ?? [],
        affectedScripts: {
          emitterScripts: affected.emitters.map((s) => s.path),
          handlerScripts: affected.handlers.map((s) => s.path)
        }
      });
    }
    return actionSuccess2({
      totalSignals: index.signalFlows.length,
      signals: index.signalFlows.map((f) => ({
        signal: f.signal,
        emitterCount: f.emitters.length,
        handlerCount: f.handlers.length,
        emitters: f.emitters,
        handlers: f.handlers
      }))
    });
  } catch (error) {
    return actionError2(error instanceof Error ? error.message : String(error));
  }
}

// dispatch.ts
var ALL_TOOLS = [...TOOLS, ...ACTION_TOOLS];
var INDEXER_TOOLS = ["get_project_index", "get_dependency_graph", "get_signal_flow"];
async function callActionTool(name, args) {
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
async function callTool(name, args) {
  try {
    if (INDEXER_TOOLS.includes(name) && !await ensureParserReady()) {
      return toolError({
        error: `${name}: the project indexer is not installed (web-tree-sitter and its WASM are missing).`,
        hint: "Run `npm install` in .playdreams/mcp-servers/. Every other Godot tool works without it."
      });
    }
    const result = callKnowledgeTool(name, args) ?? await callActionTool(name, args);
    if (result) return result;
    return toolError({
      error: `Unknown tool: ${name}`,
      availableTools: ALL_TOOLS.map((t) => t.name)
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[MCP:GodotEng] Error in tool ${name}:`, message);
    return toolError({ error: message, tool: name });
  }
}
export {
  ALL_TOOLS,
  INDEXER_TOOLS,
  SERVER_NAME,
  SERVER_VERSION,
  callTool
};
