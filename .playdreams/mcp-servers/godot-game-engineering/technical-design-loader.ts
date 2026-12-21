/**
 * Technical Design Loader for Godot Game Engineering MCP Server
 *
 * Loads technical design markdown files from the technical-designs/ directory.
 * Implements lazy loading with in-memory caching.
 *
 * File naming convention:
 *   Genre ID "casual/arcade/platformer" -> filename "casual__arcade__platformer.md"
 *   Metagame variant appends "_metagame" -> "casual__puzzle__match-3_metagame.md"
 *
 * Directory structure:
 *   resources/godot-game-engineering/
 *     technical-designs/  - Genre-specific technical design markdown files
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// Resolved relative to THIS module so the bundled server reads its own
// co-located knowledge data regardless of the launch cwd.
const TECHNICAL_DESIGNS_DIR = fileURLToPath(
  new URL("./resources/technical-designs", import.meta.url),
);

// In-memory caches
const contentCache = new Map<string, string>();
let listCache: string[] | null = null;

/** Encode a genre ID to a filename (without extension). */
function genreIdToFilename(
  genreId: string,
  type?: "gameplay" | "metagame",
): string {
  const base = genreId.replace(/\//g, "__");
  if (type === "metagame") {
    return `${base}_metagame.md`;
  }
  return `${base}.md`;
}

/** Decode a filename to a genre ID. */
function filenameToGenreId(filename: string): string {
  return filename
    .replace(/\.md$/, "")
    .replace(/_metagame$/, "")
    .replace(/__/g, "/");
}

/** List all available technical design genre IDs (excludes metagame variants). */
export function listTechnicalDesigns(): string[] {
  if (listCache) {
    return listCache;
  }

  if (!fs.existsSync(TECHNICAL_DESIGNS_DIR)) {
    return [];
  }

  const files = fs.readdirSync(TECHNICAL_DESIGNS_DIR);
  const genreIds = new Set<string>();

  for (const f of files) {
    if (!f.endsWith(".md")) {
      continue;
    }
    // Exclude metagame files from primary list
    if (f.endsWith("_metagame.md")) {
      continue;
    }
    genreIds.add(filenameToGenreId(f));
  }

  listCache = Array.from(genreIds).sort();
  return listCache;
}

/** Get technical design content by genre ID. Returns null if not found. */
export function getTechnicalDesign(
  genreId: string,
  type?: "gameplay" | "metagame",
): string | null {
  const cacheKey = type === "metagame" ? `${genreId}:metagame` : genreId;
  const cached = contentCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const filename = genreIdToFilename(genreId, type);
  const filePath = path.join(TECHNICAL_DESIGNS_DIR, filename);

  if (!fs.existsSync(filePath)) {
    return null;
  }

  const content = fs.readFileSync(filePath, "utf-8");
  contentCache.set(cacheKey, content);
  return content;
}

/** Check if a technical design exists without loading full content. */
export function hasTechnicalDesign(
  genreId: string,
  type?: "gameplay" | "metagame",
): boolean {
  const filename = genreIdToFilename(genreId, type);
  const filePath = path.join(TECHNICAL_DESIGNS_DIR, filename);
  return fs.existsSync(filePath);
}

/** Clear all caches (for testing). */
export function clearTechnicalDesignCaches(): void {
  contentCache.clear();
  listCache = null;
}
