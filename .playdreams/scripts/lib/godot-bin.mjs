import { resolveEnv } from "./env-layers.mjs";
import { context } from "./env-path-detect-editors.mjs";

// A project root requests the same layered configuration as the runners. Callers
// that already loaded it and tests can pass the resolved environment directly.
// Reuse path detection's non-spawning lookup, including its UNC exclusions.
export function resolveGodotBin({ env = process.env, onPath, root } = {}) {
  if (root) env = resolveEnv({ root, osEnv: env, warn: () => {} }).env;
  const configured = env.GODOT_BIN?.trim() || env.GODOT_EDITOR_PATH?.trim();
  if (configured) return configured;
  const find = onPath ?? context({ env }).onPath;
  return find("godot") || find("godot4") || find("godot.exe") || null;
}
