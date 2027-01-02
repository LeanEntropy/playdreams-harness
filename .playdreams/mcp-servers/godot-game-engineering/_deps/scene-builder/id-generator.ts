/**
 * Godot ID Generator
 *
 * Generates unique IDs in Godot's format for ext_resources and sub_resources.
 * Godot uses a pattern like "1_abc12" — a counter + underscore + random suffix.
 */

import { randomBytes } from "node:crypto";

/**
 * Generate a random alphanumeric suffix (5 characters) matching Godot's ID style.
 */
function randomSuffix(length = 5): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(length);
  let result = "";
  for (let i = 0; i < length; i++) {
    result += chars[bytes[i] % chars.length];
  }
  return result;
}

/**
 * Generate a unique ext_resource or sub_resource ID.
 *
 * Format: "{counter}_{suffix}" e.g., "1_abc12", "2_xyz78"
 *
 * @param counter - Numeric prefix (typically the resource index)
 * @param existingIds - Set of IDs already in use (to avoid collisions)
 */
export function generateResourceId(
  counter: number,
  existingIds: Set<string> = new Set(),
): string {
  let id: string;
  let attempts = 0;
  do {
    id = `${counter}_${randomSuffix()}`;
    attempts++;
    if (attempts > 100) {
      throw new Error(
        `Failed to generate unique ID after 100 attempts (counter=${counter})`,
      );
    }
  } while (existingIds.has(id));
  return id;
}

/**
 * Generate a descriptive sub_resource ID.
 *
 * Godot often uses the type name as part of the ID, e.g., "RectangleShape2D_player".
 *
 * @param type - Resource type (e.g., "RectangleShape2D")
 * @param hint - Optional descriptive suffix (e.g., "player")
 * @param existingIds - Set of IDs already in use
 */
export function generateSubResourceId(
  type: string,
  hint?: string,
  existingIds: Set<string> = new Set(),
): string {
  const base = hint ? `${type}_${hint}` : `${type}_${randomSuffix()}`;
  if (!existingIds.has(base)) {
    return base;
  }
  // Fallback: append random suffix
  let id: string;
  let attempts = 0;
  do {
    id = `${type}_${randomSuffix()}`;
    attempts++;
    if (attempts > 100) {
      throw new Error(
        `Failed to generate unique sub_resource ID after 100 attempts (type=${type})`,
      );
    }
  } while (existingIds.has(id));
  return id;
}

/**
 * Collect all existing resource IDs from a scene document's ext and sub resources.
 */
export function collectExistingIds(
  extResources: Array<{ id: string }>,
  subResources: Array<{ id: string }>,
): Set<string> {
  const ids = new Set<string>();
  for (const r of extResources) ids.add(r.id);
  for (const r of subResources) ids.add(r.id);
  return ids;
}
