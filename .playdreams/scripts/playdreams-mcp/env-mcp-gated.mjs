// The Keys page: which MCP servers a saved key gates. A server entry with `requiresEnv` composes
// into .mcp.json only when its keys are set (mcp-build.mjs), so saving (or clearing) such a key
// changes nothing until .mcp.json is recomposed and Claude Code restarts. The answer comes from the
// SOURCES (mcp-base.json, the engine fragment, mcp-user.json), never only the current .mcp.json:
// a server the key would turn on is, by definition, absent from it.
import nodeFs from "node:fs";
import { composeSources } from "../mcp-build.mjs";

export const MCP_BUILD_COMMAND = "node .playdreams/scripts/mcp-build.mjs";

/** The requiresEnv servers (sorted names) that list any of `keys`; [] when none or unreadable. */
export function serversGatedBy(home, keys, { fs = nodeFs, compose = composeSources } = {}) {
  if (!keys?.length) return [];
  let servers;
  try {
    servers = compose({ fsLike: fs, root: home }).mcpServers;
  } catch {
    return [];
  }
  const want = new Set(keys);
  return Object.entries(servers ?? {})
    .filter(([, s]) => Array.isArray(s?.requiresEnv) && s.requiresEnv.some((k) => want.has(k)))
    .map(([name]) => name)
    .sort();
}

/** Every key any composed server lists in requiresEnv (sorted); [] when unreadable. */
export function requiredEnvKeys(home, { fs = nodeFs, compose = composeSources } = {}) {
  let servers;
  try {
    servers = compose({ fsLike: fs, root: home }).mcpServers;
  } catch {
    return [];
  }
  const out = new Set();
  for (const s of Object.values(servers ?? {}))
    if (Array.isArray(s?.requiresEnv)) for (const k of s.requiresEnv) out.add(k);
  return [...out].sort();
}
