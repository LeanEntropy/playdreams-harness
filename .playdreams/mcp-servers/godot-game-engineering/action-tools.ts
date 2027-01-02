/**
 * MCP Action Tool Definitions for Godot Game Engineering
 *
 * P0: create_scene, add_node_to_scene, connect_signal, set_project_setting,
 *     register_autoload, add_input_action, get_project_index, validate_project
 * P1: instance_scene, set_collision_layers, create_resource,
 *     get_dependency_graph, get_signal_flow, remove_node_from_scene, set_node_property
 */

import type { Tool } from "./types";

export const ACTION_TOOLS: Tool[] = [
  // ── P0 Tools (Critical) ──────────────────────────────────────────────
  {
    name: "create_scene",
    description:
      "Create a new .tscn scene file with a root node and optional children. Returns the generated file path.",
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
              properties: { type: "object", additionalProperties: true },
            },
            required: ["name", "type"],
          },
        },
        script_path: { type: "string", description: "res:// path to attach to root node" },
        uid: { type: "string", description: "Optional UID for the scene resource" },
      },
      required: ["project_path", "scene_path", "root_name", "root_type"],
    },
  },
  {
    name: "add_node_to_scene",
    description:
      "Add a node to an existing .tscn scene file. Validates node type against known Godot types.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        scene_path: { type: "string", description: 'Relative path to the scene (e.g., "scenes/level.tscn")' },
        node_name: { type: "string", description: "Name for the new node" },
        node_type: { type: "string", description: 'Godot node type (e.g., "Sprite2D", "Timer")' },
        parent: { type: "string", description: '"." for root children (default: ".")' },
        properties: { type: "object", description: "Property overrides in Godot format", additionalProperties: true },
        script_path: { type: "string", description: "res:// path to attach to this node" },
      },
      required: ["project_path", "scene_path", "node_name", "node_type"],
    },
  },
  {
    name: "connect_signal",
    description:
      "Add a signal connection between nodes in a .tscn scene.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        scene_path: { type: "string", description: "Relative path to the scene file" },
        signal: { type: "string", description: 'Signal name (e.g., "body_entered", "timeout")' },
        from_node: { type: "string", description: 'Node path emitting the signal (e.g., "Area2D")' },
        to_node: { type: "string", description: 'Node path receiving the signal (e.g., ".")' },
        method: { type: "string", description: 'Method to call on receiver (e.g., "_on_area_entered")' },
      },
      required: ["project_path", "scene_path", "signal", "from_node", "to_node", "method"],
    },
  },
  {
    name: "set_project_setting",
    description:
      "Set a value in project.godot under any section. Creates the section if it doesn't exist.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        section: { type: "string", description: 'Section name (e.g., "application", "display", "physics")' },
        key: { type: "string", description: 'Setting key (e.g., "config/name", "window/size/viewport_width")' },
        value: { type: "string", description: 'Value in Godot format (e.g., "\\"My Game\\"", "1280", "true")' },
      },
      required: ["project_path", "section", "key", "value"],
    },
  },
  {
    name: "register_autoload",
    description:
      "Register a GDScript file as an autoload singleton in project.godot.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        name: { type: "string", description: 'Singleton name (e.g., "GameManager")' },
        script_path: { type: "string", description: 'res:// path (e.g., "res://scripts/game_manager.gd")' },
        enabled: { type: "boolean", description: "Whether the autoload is enabled (default: true)" },
      },
      required: ["project_path", "name", "script_path"],
    },
  },
  {
    name: "add_input_action",
    description:
      "Add or update an input action in project.godot with keyboard or mouse bindings.",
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
              physical: { type: "boolean", description: "Use physical keycode" },
            },
            required: ["key"],
          },
        },
        mouse_buttons: {
          type: "array",
          description: "Mouse button bindings",
          items: {
            type: "object",
            properties: {
              button_index: { type: "number", description: "1=left, 2=right, 3=middle" },
            },
            required: ["button_index"],
          },
        },
        deadzone: { type: "number", description: "Deadzone threshold (default: 0.5)" },
      },
      required: ["project_path", "action_name", "keys"],
    },
  },
  {
    name: "get_project_index",
    description:
      "Index the full Godot project and return a summary of scripts, scenes, signal flows, and autoloads. Use this to understand project structure before making changes.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
      },
      required: ["project_path"],
    },
  },
  {
    name: "validate_project",
    description:
      "Run comprehensive project validation: GDScript syntax rules, scene structure checks, and optionally Godot headless validation.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        include_headless: {
          type: "boolean",
          description: "Run godot --headless --quit for deep validation (default: false)",
        },
      },
      required: ["project_path"],
    },
  },

  // ── P1 Tools (High Value) ────────────────────────────────────────────
  {
    name: "instance_scene",
    description:
      "Add a scene instance (PackedScene reference) to an existing scene. Like dragging a .tscn into another in the editor.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        target_scene_path: { type: "string", description: "Relative path to the host scene" },
        instance_scene_path: { type: "string", description: 'res:// path to scene to instance' },
        node_name: { type: "string", description: "Name for the instanced node" },
        parent: { type: "string", description: 'Parent node path (default: ".")' },
        properties: { type: "object", description: "Property overrides (position, etc.)", additionalProperties: true },
      },
      required: ["project_path", "target_scene_path", "instance_scene_path", "node_name"],
    },
  },
  {
    name: "set_collision_layers",
    description:
      "Configure named collision layers in project.godot and optionally update nodes in scenes.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        dimension: { type: "string", enum: ["2d", "3d"], description: "Physics dimension" },
        layers: {
          type: "object",
          description: 'Layer number to name map (e.g., {"1": "player", "2": "enemies"})',
          additionalProperties: { type: "string" },
        },
      },
      required: ["project_path", "dimension", "layers"],
    },
  },
  {
    name: "create_resource",
    description:
      "Generate a .tres resource file (Theme, StyleBoxFlat, AudioBusLayout, or GradientTexture2D).",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        resource_path: { type: "string", description: 'Relative path (e.g., "resources/ui_theme.tres")' },
        resource_type: {
          type: "string",
          enum: ["Theme", "StyleBoxFlat", "AudioBusLayout", "GradientTexture2D"],
        },
        config: { type: "object", description: "Type-specific configuration", additionalProperties: true },
      },
      required: ["project_path", "resource_path", "resource_type", "config"],
    },
  },
  {
    name: "get_dependency_graph",
    description:
      "Get the dependency graph for the project or trace the impact of changes to a specific file.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        target: { type: "string", description: "Script or scene path for impact analysis (omit for full graph)" },
        max_hops: { type: "number", description: "Max dependency depth (default: 3)" },
      },
      required: ["project_path"],
    },
  },
  {
    name: "get_signal_flow",
    description:
      "Analyze signal emission and connection flow across the project. Maps emitters, receivers, and methods.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        signal_name: { type: "string", description: "Filter to specific signal (omit for all)" },
      },
      required: ["project_path"],
    },
  },
  {
    name: "remove_node_from_scene",
    description:
      "Remove a node and all its children from a .tscn scene. Also cleans up signal connections referencing removed nodes.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        scene_path: { type: "string", description: "Relative path to the scene file" },
        node_path: { type: "string", description: 'Node to remove (e.g., "Platforms/Platform3")' },
      },
      required: ["project_path", "scene_path", "node_path"],
    },
  },
  {
    name: "diagnose_build_error",
    description:
      "Analyze Godot build/export error output and return structured diagnostics with classified errors and suggested fixes. Works with GDScript parse errors, web export failures, scene/resource issues, and headless validation output.",
    inputSchema: {
      type: "object",
      properties: {
        error_log: {
          type: "string",
          description: "Raw build error output from Godot (compiler errors, export log, or headless validation output)",
        },
        build_type: {
          type: "string",
          enum: ["export_web", "export_desktop", "headless_validation", "editor_run", "unknown"],
          description: "Type of build that produced the errors (default: unknown)",
        },
        project_path: {
          type: "string",
          description: "Absolute path to the Godot project root (optional, enables dependency tracing for affected files)",
        },
      },
      required: ["error_log"],
    },
  },
  {
    name: "set_node_property",
    description:
      "Set or update a property value on an existing node in a .tscn scene.",
    inputSchema: {
      type: "object",
      properties: {
        project_path: { type: "string", description: "Absolute path to the Godot project root" },
        scene_path: { type: "string", description: "Relative path to the scene file" },
        node_path: { type: "string", description: 'Target node (e.g., ".", "Player", "UI/HealthBar")' },
        property: { type: "string", description: 'Property name (e.g., "position", "visible")' },
        value: { type: "string", description: 'Raw Godot format (e.g., "Vector2(100, 200)", "Color(1, 0, 0, 1)")' },
      },
      required: ["project_path", "scene_path", "node_path", "property", "value"],
    },
  },
];
