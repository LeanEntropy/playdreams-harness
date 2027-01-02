// Where a project's studio extensions live (plan 2026-12-23, 3.1) and whether it has any. Node
// builtins only, `fs` injectable: the studio host, the MCP tool gate and the persona tool
// expansion all ask here, so the char_extensions tool appears for all three by one rule.
import nodeFs from "node:fs";
import { join } from "node:path";

const ENGINES = ["godot", "unity", "web"];

/** { engine, game }: the harness's folder for `engine` and the game's own; null for no engine. */
export function extensionFolders(root, engine) {
  if (!ENGINES.includes(engine)) return null;
  return {
    engine: join(root, ".playdreams", "engines", engine, "studio-extensions"),
    game: join(root, ".playdreams", "studio-extensions"),
  };
}

/** True when either folder holds a folder with an extension.json, valid or not. Never throws. */
export function hasExtensions(root, engine, { fs = nodeFs } = {}) {
  if (!root) return false;
  return Object.values(extensionFolders(root, engine) ?? {}).some((dir) => {
    try {
      return fs.readdirSync(dir).some((name) => fs.existsSync(join(dir, name, "extension.json")));
    } catch {
      return false;
    }
  });
}

/**
 * What a character page may show in a frame: "none" when the project has an extension of any engine,
 * else "sketchfab" (the search dialog's own preview). A folder that cannot be read counts as one.
 */
export function pageFrames(root, { fs = nodeFs } = {}) {
  if (!root) return "none";
  const dirs = ENGINES.flatMap((engine) => Object.values(extensionFolders(root, engine)));
  const empty = [...new Set(dirs)].every((dir) => {
    try {
      return !fs.readdirSync(dir).some((name) => fs.existsSync(join(dir, name, "extension.json")));
    } catch (err) {
      return err.code === "ENOENT";
    }
  });
  return empty ? "sketchfab" : "none";
}
