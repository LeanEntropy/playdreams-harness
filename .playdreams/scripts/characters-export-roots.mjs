// Character Studio export roots and the game-dir fence (Sol review 2026-12-20 S4). A publish writes
// into the configured GAME directory, never merely somewhere under the checkout:
//   exportConfig(repoRoot)      -> { engine, exportRoots: { [profile]: absolute path } }
//   characterGameRoot(repoRoot) -> the game dir (config.gameDir; the active prototype in a
//                                  prototypes-workspace), or null when there is none
//   gameFence(gameRoot)         -> contain(path): true only for a path inside the game dir whose
//                                  existing directories below it are real (no symlink or junction)
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { gameDirMode, gameDirRel, readConfig } from "./lib/game-dir-config.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function activePrototype(repoRoot) {
  try {
    const { active, prototypes } = JSON.parse(
      readFileSync(join(repoRoot, "prototypes", "registry.json"), "utf8"),
    );
    return typeof active === "string" &&
      SLUG.test(active) &&
      prototypes[active]?.status === "active"
      ? active
      : null;
  } catch {
    return null;
  }
}

export function exportConfig(repoRoot) {
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(join(repoRoot, ".playdreams", "config.json"), "utf8"));
  } catch {
    return {};
  }
  const engine = cfg?.engine;
  const roots = cfg?.artStudio?.characters?.exportRoots;
  const exportRoots = {};
  function add(profile, path) {
    if (
      typeof path === "string" &&
      path.split("/").every((p) => /^[a-zA-Z0-9_-][a-zA-Z0-9_. -]*$/.test(p))
    )
      exportRoots[profile] = join(repoRoot, path);
  }
  if (roots !== undefined) {
    for (const profile of ["web-three", "godot4", "unity"]) add(profile, roots?.[profile]);
  } else if (engine === "web" && cfg.gameDirMode === "prototypes-workspace") {
    const active = activePrototype(repoRoot);
    if (active) add("web-three", `prototypes/${active}/public/characters`);
  }
  return { engine, exportRoots };
}

export function characterGameRoot(repoRoot) {
  const cfg = readConfig(repoRoot);
  if (gameDirMode(cfg) !== "prototypes-workspace") return join(repoRoot, gameDirRel(cfg));
  const active = activePrototype(repoRoot);
  return active ? join(repoRoot, "prototypes", active) : null;
}

export function gameFence(gameRoot) {
  return (path) => {
    try {
      if (typeof gameRoot !== "string" || typeof path !== "string") return false;
      const base = resolve(gameRoot);
      const real = realpathSync.native(base);
      const rel = relative(base, resolve(path));
      if (escapesDir(rel)) return false;
      let at = base;
      for (const part of rel ? rel.split(sep) : []) {
        at = join(at, part);
        const stat = lstatSync(at, { throwIfNoEntry: false });
        if (!stat) break;
        if (stat.isSymbolicLink() || (at !== resolve(path) && !stat.isDirectory())) return false;
      }
      // The deepest existing directory, canonical, must still be inside the canonical game dir.
      return !escapesDir(relative(real, realpathSync.native(at === base ? base : parentOf(at))));
    } catch {
      return false;
    }
  };
}

// `at` is the first missing component or the path itself: its existing parent (or itself).
function parentOf(at) {
  return lstatSync(at, { throwIfNoEntry: false }) ? at : resolve(at, "..");
}
