/**
 * Types for Godot Game Engineering MCP Server
 *
 * Defines the knowledge model for game system recipes, genre blueprints,
 * and GDScript validation rules. These types match the JSON schema in
 * resources/godot-game-engineering/*.json files.
 */

/** Source provenance for knowledge entries: a kind, or the specific origin (e.g. "PlayDreams template: bubble-shooter"). */
export type KnowledgeSource = string;

/** An MCP tool definition (the tools/list shape; the bundle carries no MCP SDK). */
export interface Tool {
  name: string;
  description?: string;
  inputSchema: { type: "object"; properties?: Record<string, unknown>; required?: string[]; [k: string]: unknown };
  annotations?: Record<string, unknown>;
}

/** Confidence level of a knowledge entry */
export type ConfidenceLevel = "verified" | "manual" | "unverified";

/** Scene tree node definition for .tscn structure */
export interface SceneNode {
  type: string;
  name: string;
  properties?: Record<string, string | number | boolean>;
  children?: SceneNode[];
}

/** Signal connection definition */
export interface SignalConnection {
  signal: string;
  from: string;
  to: string;
  method_signature: string;
}

/** Verification checks for a system recipe */
export interface VerificationChecks {
  scene_checks: string[];
  behavior_checks: string[];
  integration_checks: string[];
}

/** Error recovery guidance - maps symptom to fix */
export type ErrorRecovery = Record<string, string>;

/** project.godot configuration requirements for a system */
export interface ProjectGodotConfig {
  input_actions?: string[];
  collision_layers?: Record<string, number>;
  autoloads?: Record<string, string>;
  physics?: Record<string, number>;
  display?: Record<string, string | number>;
}

/** System recipe - complete implementation guide for one game system in Godot 4.6+ */
export interface SystemRecipe {
  id: string;
  source: KnowledgeSource;
  confidence: ConfidenceLevel;
  system: string;
  genre_id?: string;
  last_updated: string;
  scene_tree: SceneNode | null;
  tscn_snippet: string | null;
  gdscript: string;
  project_godot_config: ProjectGodotConfig;
  signal_connections: SignalConnection[];
  depends_on: string[];
  required_assets: string[];
  asset_fallback: string;
  common_mistakes: string[];
  verification: VerificationChecks;
  error_recovery: ErrorRecovery;
  /** Where to place the script and scene files in the project */
  file_paths: Record<string, string>;
  /** Guidance for common modifications agents will need to make */
  adaptation_guide: string[];
  /** Preview image URLs (e.g. from GodotShaders.com thumbnails) */
  preview_images?: string[];
  /** Source URLs for the original shader/effect (godotshaders.com pages, GitHub repos) */
  source_urls?: string[];
  /** Searchable tags for discovery */
  tags?: string[];
}

/**
 * Lightweight recipe entry in the search index — no code, just metadata.
 * Fields that are optional on SystemRecipe (tags, preview_images, source_urls)
 * are required here with empty-array defaults, since the index is a materialized view.
 */
export interface RecipeIndexEntry {
  id: string;
  system: string;
  title: string;
  description: string;
  tags: string[];
  preview_images: string[];
  source_urls: string[];
  last_updated: string;
  genre_id?: string;
  web_compatible?: boolean;
}

/** Full recipe search index loaded into memory on MCP startup for fast discovery queries */
export interface RecipeIndex {
  generated_at: string;
  version: number;
  count: number;
  entries: RecipeIndexEntry[];
}

/** Input action definition in a genre blueprint */
export interface InputAction {
  keyboard?: string;
  keyboard_alt?: string;
  mouse?: string;
  description?: string;
}

/** System entry in a genre blueprint - can be a plain string or object with role */
export type BlueprintSystem = string | { id: string; role: string };

/** Autoload entry in a genre blueprint - can be a plain path or object with purpose */
export type BlueprintAutoload = string | { path: string; purpose: string };

/** Genre blueprint - ordered composition of recipes for a genre */
export interface GenreBlueprint {
  genre_id: string;
  scope: string;
  systems: BlueprintSystem[];
  collision_layers: Record<string, number>;
  input_actions: Record<string, InputAction>;
  physics: Record<string, number>;
  autoloads: Record<string, BlueprintAutoload>;
  build_order: string[];
  display?: Record<string, string | number>;
  /** Main scene structure showing how systems compose */
  project_structure?: {
    main_scene: string;
    main_scene_script: string;
    scene_hierarchy: Record<string, string[]>;
  };
  /** Which universal recipes this genre expects */
  universal_dependencies?: string[];
}

/** GDScript validation rule */
export interface ValidationRule {
  id: string;
  name: string;
  category: "syntax" | "best-practice" | "structural" | "security" | "godot46";
  severity: "error" | "warning";
  wrong_pattern: string;
  wrong_example: string;
  correct_example: string;
  explanation: string;
  /** Only apply rule when file path contains this string (case-insensitive) */
  path_pattern?: string;
  /** Skip the rule when the forward-slashed file path contains this string (case-insensitive) */
  exclude_path_pattern?: string;
  /** Only report when match count exceeds this threshold */
  threshold?: number;
  /**
   * Target platform this rule is scoped to. "web" marks a web-export-only concern
   * (browser sandbox / JavaScriptBridge / variable-path load); it is suppressed only
   * when the project declares targets that do NOT include "web". Absent = applies to
   * every target (the conservative default).
   */
  scope?: "web";
}

/** Validation rules file structure */
export interface ValidationRulesFile {
  version: string;
  godot_version: string;
  rules: ValidationRule[];
}

/** Single validation issue found in code */
export interface ValidationIssue {
  rule_id: string;
  severity: "error" | "warning";
  line: number;
  message: string;
  wrong: string;
  correct: string;
}

/** Result of validating GDScript code */
export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  errors_count: number;
  warnings_count: number;
}
