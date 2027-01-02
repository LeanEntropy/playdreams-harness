/**
 * Knowledge Loader for Godot Game Engineering MCP Server
 *
 * Loads recipes, blueprints, and validation rules from JSON files.
 * Implements lazy loading with in-memory caching.
 *
 * Directory structure:
 *   resources/
 *     recipes/          - System recipe JSON files
 *     blueprints/       - Genre blueprint JSON files
 *     _index.json       - Hand-kept recipe search index
 *     validation-rules.json - GDScript validation rules
 *   resources-private/  - OPTIONAL overlay, same layout (recipes/, blueprints/, _index.json):
 *                         licence-restricted knowledge kept out of the public tree. Read only
 *                         when present; absent, the server serves the public set with no error.
 *                         Co-located in an install that carries it; in a harness checkout it is
 *                         read from the dev checkout's private overlay (lib/private-overlay.mjs),
 *                         which never activates in a game project.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { overlayPath } from "../../scripts/lib/private-overlay.mjs";
import type { SystemRecipe, GenreBlueprint, RecipeIndex, RecipeIndexEntry } from "./types";

// Resolved relative to THIS module so the bundled server reads its own
// co-located knowledge data regardless of the launch cwd. The resources/
// directory is a sibling of this file inside the bundled MCP server.
const KNOWLEDGE_BASE = fileURLToPath(new URL("./resources", import.meta.url));
const PRIVATE_BASE = fileURLToPath(new URL("./resources-private", import.meta.url));
// The checkout root is four levels up from resources/ (.playdreams/mcp-servers/<server>/resources).
const OVERLAY_BASE = overlayPath(
  path.resolve(KNOWLEDGE_BASE, "..", "..", "..", ".."),
  ".playdreams/mcp-servers/godot-game-engineering/resources-private",
);
// Public first, then the optional private overlays. An id present in several resolves to the first.
const PRIVATE_BASES = OVERLAY_BASE ? [PRIVATE_BASE, OVERLAY_BASE] : [PRIVATE_BASE];
const BASES = [KNOWLEDGE_BASE, ...PRIVATE_BASES];

/** JSON ids (file stems) in <base>/<sub> across every base, de-duplicated, in base order. */
function listIds(sub: string): string[] {
  const ids = new Set<string>();
  for (const base of BASES) {
    const dir = path.join(base, sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith(".json")) ids.add(f.replace(".json", ""));
  }
  return [...ids];
}

/** The first existing <base>/<sub>/<id>.json, or null. */
function findFile(sub: string, id: string): string | null {
  for (const base of BASES) {
    const p = path.join(base, sub, `${id}.json`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// In-memory caches
const recipeCache = new Map<string, SystemRecipe>();
const blueprintCache = new Map<string, GenreBlueprint>();
let recipeListCache: string[] | null = null;
let blueprintListCache: string[] | null = null;

// Path to the generated search index (relative to knowledge base root)
const INDEX_PATH = path.join(KNOWLEDGE_BASE, "_index.json");

// In-memory index cache
let indexCache: RecipeIndex | null = null;

/** List all available recipe IDs. */
export function listRecipes(): string[] {
  if (recipeListCache) {
    return recipeListCache;
  }

  recipeListCache = listIds("recipes");
  return recipeListCache;
}

/** List all available blueprint IDs (genre IDs). */
export function listBlueprints(): string[] {
  if (blueprintListCache) {
    return blueprintListCache;
  }

  blueprintListCache = listIds("blueprints");
  return blueprintListCache;
}

/** Get a system recipe by ID. Returns null if not found. */
export function getRecipe(recipeId: string): SystemRecipe | null {
  const cached = recipeCache.get(recipeId);
  if (cached) {
    return cached;
  }

  const filePath = findFile("recipes", recipeId);
  if (!filePath) {
    return null;
  }

  const content = fs.readFileSync(filePath, "utf-8");
  const recipe = JSON.parse(content) as SystemRecipe;
  recipeCache.set(recipeId, recipe);
  return recipe;
}

/** Get a genre blueprint by genre ID. Returns null if not found. */
export function getBlueprint(genreId: string): GenreBlueprint | null {
  const cached = blueprintCache.get(genreId);
  if (cached) {
    return cached;
  }

  const filePath = findFile("blueprints", genreId);
  if (!filePath) {
    return null;
  }

  const content = fs.readFileSync(filePath, "utf-8");
  const blueprint = JSON.parse(content) as GenreBlueprint;
  blueprintCache.set(genreId, blueprint);
  return blueprint;
}

/**
 * Find recipes matching a system type, optionally filtered by genre.
 * If genre_id is provided, prefers genre-specific recipes but falls back to generic.
 */
export function findRecipes(system: string, genreId?: string): SystemRecipe[] {
  const allIds = listRecipes();
  const matches: SystemRecipe[] = [];

  for (const id of allIds) {
    const recipe = getRecipe(id);
    if (!recipe || recipe.system !== system) {
      continue;
    }

    if (genreId && recipe.genre_id === genreId) {
      // Exact genre match - highest priority
      matches.unshift(recipe);
    } else {
      // Generic or different-genre recipe - lower priority
      matches.push(recipe);
    }
  }

  return matches;
}

/** The private overlays' index entries; [] when no overlay (or index) is present. */
function privateIndexEntries(): RecipeIndexEntry[] {
  const out: RecipeIndexEntry[] = [];
  for (const base of PRIVATE_BASES) {
    try {
      const raw = fs.readFileSync(path.join(base, "_index.json"), "utf-8");
      out.push(...((JSON.parse(raw) as RecipeIndex).entries ?? []));
    } catch {
      /* absent or unreadable: this base adds nothing */
    }
  }
  return out;
}

/** Load the recipe index (public + optional private overlay), cache it. Empty if missing. */
export function loadIndex(): RecipeIndex {
  if (indexCache) return indexCache;
  let index: RecipeIndex;
  try {
    index = JSON.parse(fs.readFileSync(INDEX_PATH, "utf-8")) as RecipeIndex;
  } catch {
    // Index not generated yet — return empty, searchRecipes will return []
    index = { generated_at: "", version: 1, count: 0, entries: [] };
  }
  const seen = new Set(index.entries.map((e) => e.id));
  const extra = privateIndexEntries().filter((e) => !seen.has(e.id) && seen.add(e.id));
  if (extra.length)
    index = { ...index, count: index.entries.length + extra.length, entries: [...index.entries, ...extra] };
  indexCache = index;
  return indexCache;
}

/** Score a recipe index entry against a query string. Returns 0 if no match. */
function scoreEntry(entry: RecipeIndexEntry, query: string): number {
  if (!query) return 1; // empty query matches all
  const q = query.toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  let score = 0;

  for (const word of words) {
    if (entry.id.includes(word)) score += 30;
    if (entry.title.toLowerCase().includes(word)) score += 25;
    if (entry.tags.some(t => t.includes(word))) score += 20;
    if (entry.description.toLowerCase().includes(word)) score += 10;
    if (entry.system.includes(word)) score += 5;
  }

  return score;
}

export interface SearchRecipesOptions {
  system?: string;
  web_compatible?: boolean;
  has_preview?: boolean;
  limit?: number;
}

/**
 * Search the recipe index by query string with optional filters.
 * Returns lightweight RecipeIndexEntry[] sorted by relevance — NOT full recipes.
 * Call getRecipe(entry.id) to load the full recipe for implementation.
 */
export function searchRecipes(
  query: string,
  options: SearchRecipesOptions = {}
): RecipeIndexEntry[] {
  const { system, web_compatible, has_preview, limit = 10 } = options;
  const index = loadIndex();

  return index.entries
    .filter(entry => {
      if (system && entry.system !== system) return false;
      if (web_compatible !== undefined && entry.web_compatible !== web_compatible) return false;
      if (has_preview && entry.preview_images.length === 0) return false;
      return true;
    })
    .map(entry => ({ entry, score: scoreEntry(entry, query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ entry }) => entry);
}

/** Clear all caches (for testing/hot-reload). */
export function clearCaches(): void {
  recipeCache.clear();
  blueprintCache.clear();
  recipeListCache = null;
  blueprintListCache = null;
  indexCache = null;
}
