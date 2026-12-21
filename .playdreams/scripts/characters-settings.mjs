// Character Studio project settings: <repo>/.playdreams/var/characters/settings.json.
// `jobs` (local Blender jobs, off by default) and `autoPartsPalette` (the seg-1 colour priors the
// Parts pane uses). Reads fall back per field; writes validate the whole result and land atomically.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "./memory-write.mjs";

const SETTINGS_PATH = join(".playdreams", "var", "characters", "settings.json");
const PARTS = new Set(["hair", "head", "top", "hands", "trousers", "socks", "boots"]);

// The package's seg-1 palette as data (studio-plugins/characters/client/segment.js).
export const DEFAULT_AUTO_PARTS_PALETTE = Object.freeze(
  [
    ["hair", "#6f2f11"],
    ["hair", "#97481e"],
    ["head", "#dc8f62"],
    ["head", "#b26844"],
    ["top", "#ddb991"],
    ["top", "#9d7a53"],
    ["hands", "#da8656"],
    ["hands", "#a8552d"],
    ["trousers", "#6d5d39"],
    ["trousers", "#4e4529"],
    ["socks", "#b25121"],
    ["socks", "#984118"],
    ["boots", "#6e4526"],
    ["boots", "#492e19"],
  ].map(([part, hex]) => Object.freeze({ part, hex })),
);

function validPalette(rows) {
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.length <= 64 &&
    rows.every(
      (row) =>
        row &&
        typeof row === "object" &&
        Object.keys(row).length === 2 &&
        PARTS.has(row.part) &&
        typeof row.hex === "string" &&
        /^#[0-9a-f]{6}$/.test(row.hex),
    )
  );
}

const copyPalette = (rows) => rows.map(({ part, hex }) => ({ part, hex }));

/** @returns {{ jobs: boolean, autoPartsPalette: Array<{ part: string, hex: string }> }} */
export function readCharacterSettings(repoRoot) {
  let stored = {};
  try {
    stored = JSON.parse(readFileSync(join(repoRoot, SETTINGS_PATH), "utf8")) ?? {};
  } catch {
    stored = {};
  }
  return {
    jobs: stored.jobs === true,
    autoPartsPalette: copyPalette(
      validPalette(stored.autoPartsPalette) ? stored.autoPartsPalette : DEFAULT_AUTO_PARTS_PALETTE,
    ),
  };
}

/** Patch `jobs` and/or `autoPartsPalette`. Throws on any other key or an invalid value. */
export function writeCharacterSettings(repoRoot, patch) {
  const keys =
    patch && typeof patch === "object" && !Array.isArray(patch) ? Object.keys(patch) : [];
  const ok =
    keys.length > 0 &&
    keys.every((k) => k === "jobs" || k === "autoPartsPalette") &&
    (!("jobs" in patch) || typeof patch.jobs === "boolean") &&
    (!("autoPartsPalette" in patch) || validPalette(patch.autoPartsPalette));
  if (!ok) throw new Error("Invalid character settings");
  const next = { ...readCharacterSettings(repoRoot), ...patch };
  next.autoPartsPalette = copyPalette(next.autoPartsPalette);
  atomicWrite(join(repoRoot, SETTINGS_PATH), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
