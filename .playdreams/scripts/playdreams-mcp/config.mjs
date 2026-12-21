// Project root, config read and config watch for the playdreams MCP server.
// Every path here is inside the project; nothing reads OS temp or the home dir.
import { existsSync, readFileSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CONFIG_REL = ".playdreams/config.json";
const HERE = dirname(fileURLToPath(import.meta.url));

/** CLAUDE_PROJECT_DIR when set, else three levels above this module (.playdreams/scripts/playdreams-mcp). */
export function projectRoot(env = process.env) {
  const d = env.CLAUDE_PROJECT_DIR;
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
 * The Phase 0 go/no-go switch for live channel push: `studio.channelPush`, absent = false. The
 * `claude/channel` capability is always advertised; this governs only whether the server pushes.
 * The switch alone does nothing: push is live only when claude was started by studio-launch.mjs,
 * which sets PLAYDREAMS_CHANNEL_FLAG=1 (pd-tools.mjs channelState).
 */
export const channelPushEnabled = (config) => config?.studio?.channelPush === true;

/** The studio-rewake waiter's longest wait after a turn, in hours: `studio.wakeHours`. */
export const WAKE_HOURS = Object.freeze({ default: 8, min: 0.15, max: 12 });

/** `studio.wakeHours` clamped to WAKE_HOURS; absent or not a number is the default. */
export function wakeHours(config) {
  const h = config?.studio?.wakeHours;
  if (typeof h !== "number" || !Number.isFinite(h)) return WAKE_HOURS.default;
  return Math.min(WAKE_HOURS.max, Math.max(WAKE_HOURS.min, h));
}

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
