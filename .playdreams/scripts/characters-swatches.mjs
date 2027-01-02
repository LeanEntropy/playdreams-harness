// Character Studio tint swatches, read from the art direction's `palette` and nothing else.
// READ-ONLY: Jen stays the single writer of art-direction.json. No art direction means no swatches,
// and the studio then offers "Original" only.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ART_DIRECTION_PATH = join(".playdreams", "var", "jen", "art-direction.json");
export const SWATCH_CAP = 24;

/** "#rgb", "#rgba", "#rrggbb" or "#rrggbbaa" -> "#rrggbb" (alpha dropped), else null. */
export function normaliseHex(value) {
  if (typeof value !== "string") return null;
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim());
  if (!m) return null;
  const digits = m[1].toLowerCase();
  const rgb =
    digits.length <= 4 ? [...digits.slice(0, 3)].map((d) => d + d).join("") : digits.slice(0, 6);
  return `#${rgb}`;
}

// Walks flat name->hex, grouped name->{hex, role} and nested groups, in document order.
function walk(node, path, out) {
  if (out.length >= SWATCH_CAP || node === null || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    const name = path ? `${path}/${key}` : key;
    const direct = normaliseHex(value);
    const grouped =
      value && typeof value === "object" && !Array.isArray(value) ? normaliseHex(value.hex) : null;
    const hex = direct ?? grouped;
    if (hex) {
      if (!out.some((s) => s.hex === hex)) out.push({ name, hex });
    } else if (value && typeof value === "object") walk(value, name, out);
    if (out.length >= SWATCH_CAP) return;
  }
}

/** @returns {Array<{ name: string, hex: string }>} at most 24, deduped by hex, first name kept. */
export function artDirectionSwatches(repoRoot) {
  let palette;
  try {
    palette = JSON.parse(readFileSync(join(repoRoot, ART_DIRECTION_PATH), "utf8"))?.palette;
  } catch {
    return [];
  }
  const out = [];
  walk(palette, "", out);
  return out;
}
