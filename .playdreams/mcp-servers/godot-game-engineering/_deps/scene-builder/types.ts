/**
 * Scene Builder Types
 *
 * Full document model for Godot .tscn scene files and project.godot.
 * Designed for round-trip: parse → mutate → serialize without data loss.
 */

// ---------------------------------------------------------------------------
// .tscn Scene Document
// ---------------------------------------------------------------------------

/** Top-level scene document — the full content of a .tscn file. */
export interface SceneDocument {
  /** Header metadata (format version, uid) */
  header: SceneHeader;
  /** External resource references (scripts, textures, packed scenes) */
  extResources: ExtResourceEntry[];
  /** Inline sub-resources (shapes, gradients, style boxes) */
  subResources: SubResourceEntry[];
  /** Node tree — ordered list (root first, then children in tree order) */
  nodes: SceneNode[];
  /** Signal connections (always at end of file) */
  connections: SceneConnection[];
}

export interface SceneHeader {
  /** Always 3 for Godot 4.x */
  format: number;
  /** Number of ext_resource + sub_resource entries. Auto-calculated on serialize. */
  loadSteps: number;
  /** Optional unique identifier (e.g., "uid://blank_main_scene") */
  uid?: string;
}

export interface ExtResourceEntry {
  /** Unique ID within the scene (e.g., "1_main", "2_body") */
  id: string;
  /** Resource type: "Script", "Texture2D", "PackedScene", etc. */
  type: string;
  /** Resource path (e.g., "res://scripts/player.gd") */
  path: string;
  /** Optional UID (e.g., "uid://dkrq0yv6cgnvw") */
  uid?: string;
}

export interface SubResourceEntry {
  /** Unique ID within the scene (e.g., "RectangleShape2D_player") */
  id: string;
  /** Resource type (e.g., "RectangleShape2D", "Gradient", "StyleBoxFlat") */
  type: string;
  /** Property key-value pairs — values are raw Godot format strings */
  properties: Record<string, string>;
}

export interface SceneNode {
  /** Node name (e.g., "Player", "Sprite2D") */
  name: string;
  /** Godot node type (e.g., "CharacterBody2D", "Sprite2D"). Absent for instanced scenes. */
  type?: string;
  /**
   * Parent path relative to root.
   * - undefined for the root node
   * - "." for direct children of root
   * - "UI/Panel" for deeper nesting
   */
  parent?: string;
  /** If this node is a scene instance, the ext_resource ID */
  instanceRef?: string;
  /** Property key-value pairs — values are raw Godot format strings */
  properties: Record<string, string>;
}

export interface SceneConnection {
  /** Signal name (e.g., "pressed", "body_entered") */
  signal: string;
  /** Source node path (e.g., "UI/LeftPanel/Button") */
  from: string;
  /** Target node path (e.g., ".") */
  to: string;
  /** Handler method name (e.g., "_on_button_pressed") */
  method: string;
  /** Optional connection flags */
  flags?: number;
}

// ---------------------------------------------------------------------------
// project.godot Document
// ---------------------------------------------------------------------------

/** Parsed project.godot file — INI-like format with typed sections. */
export interface ProjectGodotDocument {
  /** Config version (always 5 for Godot 4.x) */
  configVersion: number;
  /** Sections keyed by name (e.g., "application", "display", "input") */
  sections: Record<string, ProjectGodotSection>;
  /** Top-level comments (before first section) */
  headerComments: string[];
}

export interface ProjectGodotSection {
  /** Section name (e.g., "application", "autoload") */
  name: string;
  /** Key-value pairs — values are raw Godot format strings */
  entries: Record<string, string>;
  /** Inline comments within the section */
  comments: string[];
}

// ---------------------------------------------------------------------------
// Input action helpers
// ---------------------------------------------------------------------------

/** High-level input event descriptor (converted to Godot's Object(...) format) */
export interface InputEventKeyDescriptor {
  /** Key name or physical keycode (e.g., "space", "a", "left") */
  key: string;
  /** Whether to use physical keycode mapping (default: true) */
  physical?: boolean;
}

export interface InputEventMouseDescriptor {
  /** Mouse button index (1 = left, 2 = right, 3 = middle) */
  buttonIndex: number;
}

export type InputEventDescriptor =
  | InputEventKeyDescriptor
  | InputEventMouseDescriptor;

/** Input action configuration */
export interface InputAction {
  /** Action name (e.g., "move_left", "jump") */
  name: string;
  /** Deadzone value (default: 0.5) */
  deadzone?: number;
  /** Input events that trigger this action */
  events: InputEventDescriptor[];
}

// ---------------------------------------------------------------------------
// .tres Resource Document
// ---------------------------------------------------------------------------

/** Parsed .tres resource file */
export interface ResourceDocument {
  /** Resource type (e.g., "Theme", "StyleBoxFlat", "AudioBusLayout") */
  type: string;
  /** Optional UID */
  uid?: string;
  /** External resource references */
  extResources: ExtResourceEntry[];
  /** Sub-resources */
  subResources: SubResourceEntry[];
  /** Top-level resource properties */
  properties: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Tool result types
// ---------------------------------------------------------------------------

/** Result returned by action tools */
export interface ActionResult {
  success: boolean;
  /** Files that were modified */
  filesModified: string[];
  /** Human-readable summary */
  message: string;
  /** Error details (when success=false) */
  error?: string;
}

// ---------------------------------------------------------------------------
// Godot value formatting helpers (type tags for the serializer)
// ---------------------------------------------------------------------------

/**
 * Known Godot node types for validation.
 * Not exhaustive — covers the most common 2D and 3D types.
 */
export const KNOWN_NODE_TYPES = new Set([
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
  "HTTPRequest",
]);
