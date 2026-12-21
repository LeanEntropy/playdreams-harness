/**
 * Addon Loader for the MCP Server
 *
 * Reads addons.json cache file with in-memory caching.
 * Mirrors the knowledge-loader.ts pattern: no DB dependency,
 * pure file reads with lazy loading.
 *
 * Used by: dispatch-knowledge.ts
 */

import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import type {
  AddonDetail,
  AddonSearchResult,
  AddonSearchParams,
  AddonCategory,
} from "./types";

// Resolved relative to THIS module so the bundled server reads its own
// co-located addon cache regardless of the launch cwd. This loader lives in
// _deps/addon-library/, so the data is two levels up at the server root.
const CACHE_FILE = fileURLToPath(
  new URL("../../resources/addons.json", import.meta.url),
);

interface AddonCacheFile {
  version: number;
  generated_at: string;
  addons: AddonDetail[];
}

// In-memory cache
let addonCache: AddonDetail[] | null = null;
let cacheLoadedAt: number | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

/** Load addons from the JSON cache file. */
function loadAddons(): AddonDetail[] {
  const now = Date.now();
  if (addonCache && cacheLoadedAt && now - cacheLoadedAt < CACHE_TTL_MS) {
    return addonCache;
  }

  if (!fs.existsSync(CACHE_FILE)) {
    console.error("[AddonLoader] Cache file not found:", CACHE_FILE);
    return [];
  }

  try {
    const content = fs.readFileSync(CACHE_FILE, "utf-8");
    const data = JSON.parse(content) as AddonCacheFile;
    addonCache = data.addons;
    cacheLoadedAt = now;
    return addonCache;
  } catch (error) {
    console.error("[AddonLoader] Failed to load cache:", error);
    return [];
  }
}

/** Search addons by query string and optional filters. */
export function searchAddons(params: AddonSearchParams): AddonSearchResult[] {
  let results = loadAddons();

  // Filter by category
  if (params.category) {
    results = results.filter((a) => a.category === params.category);
  }

  // Filter by web compatibility
  if (params.web_compatible !== undefined) {
    results = results.filter((a) => a.web_compatible === params.web_compatible);
  }

  // Filter by scope fit
  if (params.scope) {
    results = results.filter(
      (a) => a.scope_fit === params.scope || a.scope_fit === "both",
    );
  }

  // Text search across name, description, tags
  if (params.query) {
    const q = params.query.toLowerCase();
    results = results.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        (a.description?.toLowerCase().includes(q) ?? false) ||
        a.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }

  // Map to compact search result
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
    tags: a.tags,
  }));
}

/** Get full details for a single addon by slug. */
export function getAddonDetail(slug: string): AddonDetail | null {
  const addons = loadAddons();
  return addons.find((a) => a.slug === slug) ?? null;
}

/** List all unique categories that have at least one addon. */
export function listAddonCategories(): AddonCategory[] {
  const addons = loadAddons();
  const categories = new Set<AddonCategory>();
  for (const addon of addons) {
    categories.add(addon.category);
  }
  return Array.from(categories).sort();
}

/** Clear the in-memory cache (for testing/hot-reload). */
export function clearAddonCache(): void {
  addonCache = null;
  cacheLoadedAt = null;
}
