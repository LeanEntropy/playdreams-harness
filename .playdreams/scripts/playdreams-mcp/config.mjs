// Project root, config read and config watch for the playdreams MCP server.
// Every path here is inside the project; nothing reads OS temp or the home dir.
import { existsSync, readFileSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CONFIG_REL = ".playdreams/config.json";
const HERE = dirname(fileURLToPath(import.meta.url));

/** HARNESS_PROJECT_DIR when set, else three levels above this module (.playdreams/scripts/playdreams-mcp). */
export function projectRoot(env = process.env) {
  const d = env.HARNESS_PROJECT_DIR;
  if (typeof d === "string" && d.trim() !== "") return resolve(d);
  return resolve(HERE, "..", "..", "..");
}

/** The parsed config, or {} when it is absent or unreadable. Never throws. */
export function readConfig(root) {
  try {
    const v = JSON.parse(readFileSync(join(root, CONFIG_REL), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export const engineOf = (config) => (typeof config?.engine === "string" ? config.engine : null);

/** Absent installProfile means `full`. */
export const installProfileOf = (config) =>
  typeof config?.installProfile === "string" && config.installProfile !== ""
    ? config.installProfile
    : "full";

/**
 * Where a Studio tab opened without an edit target writes (plan 2026-11-18 §10):
 * `studio.defaultEditDestination`, whose one accepted value is "main" (the primary working tree).
 * Absent or anything else (a worktree path included: the file is committed, worktrees are not) is
 * null, and the tab asks on its first checkout write.
 */
export const defaultEditDestination = (config) =>
  config?.studio?.defaultEditDestination === "main" ? "main" : null;

/**
 * Watch `.playdreams/config.json` and call `onChange(config)` once per burst of writes, after
 * `debounceMs` of quiet. The directory is watched, not the file, so an editor's atomic
 * replace (write temp + rename) keeps being seen.
 */
export function watchConfig(root, onChange, { debounceMs = 250 } = {}) {
  const dir = join(root, dirname(CONFIG_REL));
  if (!existsSync(dir)) return { close() {} };
  let timer = null;
  let watcher;
  try {
    watcher = watch(dir, (_event, name) => {
      if (name && String(name) !== "config.json") return;
      clearTimeout(timer);
      timer = setTimeout(() => onChange(readConfig(root)), debounceMs);
    });
  } catch {
    return { close() {} };
  }
  watcher.on("error", () => {});
  return {
    close() {
      clearTimeout(timer);
      watcher.close();
    },
  };
}
