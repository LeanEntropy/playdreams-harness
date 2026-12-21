/**
 * TypeScript interfaces for the Godot Addon Library.
 *
 * These types are used by the admin API, MCP tools, and cache generator.
 * The source of truth is the Drizzle schema in lib/db/schema.ts.
 */

// All 19 addon categories
export type AddonCategory =
  | "dialogue"
  | "state_machine"
  | "ai_behavior"
  | "networking"
  | "multiplayer"
  | "ui_framework"
  | "audio"
  | "vfx"
  | "physics"
  | "input"
  | "save_load"
  | "localization"
  | "testing"
  | "camera"
  | "procedural_generation"
  | "tilemap"
  | "animation"
  | "shaders"
  | "debugging"
  | "monetization"
  | "other";

export type AddonInstallComplexity = "low" | "medium" | "high";

export type AddonScopeFit = "prototype" | "full_game" | "both";

/** Compact search result returned by the search_addons MCP tool. */
export interface AddonSearchResult {
  slug: string;
  name: string;
  description: string | null;
  category: AddonCategory;
  web_compatible: boolean;
  install_complexity: AddonInstallComplexity;
  scope_fit: AddonScopeFit;
  github_stars: number | null;
  tags: string[];
}

/** Full addon detail returned by get_addon_details MCP tool. */
export interface AddonDetail {
  slug: string;
  name: string;
  description: string | null;
  repo_url: string;
  docs_url: string | null;
  license: string | null;
  godot_version_min: string | null;
  godot_version_tested: string | null;
  web_compatible: boolean;
  mobile_compatible: boolean;
  desktop_compatible: boolean;
  category: AddonCategory;
  tags: string[];
  scope_fit: AddonScopeFit;
  install_complexity: AddonInstallComplexity;
  can_auto_install: boolean;
  install_instructions: string | null;
  pros: string[];
  cons: string[];
  when_to_use: string | null;
  when_not_to_use: string | null;
  github_stars: number | null;
  last_commit_date: string | null;
  open_issues: number | null;
  is_archived: boolean;
  repo_accessible: boolean;
  docs_accessible: boolean;
}

/** Search/filter parameters for addon queries. */
export interface AddonSearchParams {
  query?: string;
  category?: AddonCategory;
  web_compatible?: boolean;
  scope?: AddonScopeFit;
  limit?: number;
}

/** Health check result for a single addon. */
export interface AddonHealthResult {
  slug: string;
  name: string;
  repo_accessible: boolean;
  docs_accessible: boolean;
  github_stars: number | null;
  open_issues: number | null;
  is_archived: boolean;
  last_commit_date: string | null;
  latest_release_tag: string | null;
  latest_release_date: string | null;
  detected_godot_version: string | null;
  checked_at: string;
}

/** Aggregate stats for the admin dashboard. */
export interface AddonLibraryStats {
  total: number;
  active: number;
  broken: number;
  stale: number;
  archived: number;
}
