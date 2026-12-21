// The old pd-* MCP layout after the alias window closed (M3.2). Subagents (Civi, Jen, Dani) are
// granted PlayDreams tools only by their unified mcp__playdreams__* names, and the action gate
// matches only those, so a project whose .mcp.json still serves pd-* servers (its migration probe
// keeps failing, or it was hand-rolled back before the rollback was retired) has subagents with NO
// PlayDreams MCP tools. That must never be silent: this one line names it and the fix. The session
// start and the migration print it; the update never blocks on it. File reads only, never throws.
import nodeFs from "node:fs";
import { join } from "node:path";
import { unifiedPrefixOf } from "./mcp-renamed.mjs";

const readJson = (fsLike, p) => {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

/** The pd-* server names a full install's `.mcp.json` still serves; [] otherwise. */
export function legacyLayoutServers(root, { fsLike = nodeFs } = {}) {
  const config = readJson(fsLike, join(root, ".playdreams", "config.json"));
  if (!config) return [];
  const profile = config.installProfile;
  if (typeof profile === "string" && profile !== "" && profile !== "full") return [];
  const servers = readJson(fsLike, join(root, ".mcp.json"))?.mcpServers ?? {};
  return Object.keys(servers).filter((n) => unifiedPrefixOf(n));
}

/** `[mcp]` line for a project still on the old layout, with the fix; null when not. */
export function legacyLayoutLine(root, { fsLike = nodeFs } = {}) {
  const servers = legacyLayoutServers(root, { fsLike });
  if (!servers.length) return null;
  const fix =
    "run node .playdreams/scripts/migrations/playdreams-mcp.mjs (a failed probe names its cause; node .playdreams/scripts/preflight.mjs lists missing MCP deps)";
  return `[mcp] this project still serves the old ${servers.join(", ")} MCP servers. Subagents (Civi, Jen, Dani) are granted only mcp__playdreams__* tools, so they have NO PlayDreams MCP tools, and pd-godot-engineering writes skip the action gate. The old layout is retired. Fix: ${fix}, then restart Claude Code.`;
}
