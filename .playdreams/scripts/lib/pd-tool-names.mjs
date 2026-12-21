// pd-tool-names — the reversible name map of the unified `playdreams` MCP server (plan, MCP tool
// surface). A forwarded tool is `<group>_<upstream tool>`: `godot_create_scene` is
// `create_scene` on pd-godot-engineering. The server's own tools (pd, chat, studio, art, civcharts) keep their
// names and belong to the local server. Group names hold no `_`, so the first `_` splits a name.
// Leaf module: imports only the rename tables (lib/mcp-renamed.mjs holds the one mapping).
import { RENAMED, TOOL_RENAMED, UNIFIED_SERVER } from "./mcp-renamed.mjs";

export const LOCAL_SERVER = UNIFIED_SERVER;
export const LOCAL_GROUPS = Object.freeze(["pd", "chat", "studio", "art", "char", "civcharts"]);

/** Forwarded group -> its upstream server (the shipped pd- name). */
export const UNIFIED_GROUPS = Object.freeze(
  Object.fromEntries(Object.entries(TOOL_RENAMED).map(([s, prefix]) => [prefix.slice(0, -1), s])),
);

const GROUP_OF_SERVER = new Map(Object.entries(UNIFIED_GROUPS).map(([g, s]) => [s, g]));
const TOOL_ID = "mcp__playdreams__";

// An old or underscore-spelled server name -> its shipped pd- name.
function canonicalServer(server) {
  const s = String(server ?? "");
  const dashed = s.replaceAll("_", "-");
  for (const cand of [s, dashed]) {
    if (GROUP_OF_SERVER.has(cand) || cand === LOCAL_SERVER) return cand;
    if (Object.hasOwn(RENAMED, cand)) return RENAMED[cand];
  }
  return null;
}

const splitGroup = (name) => {
  const i = name.indexOf("_");
  return i > 0 && i < name.length - 1 ? [name.slice(0, i), name.slice(i + 1)] : null;
};

/** The unified name of `tool` on `server`, or null when the pair has no unified name. */
export function toUnified(server, tool) {
  const s = canonicalServer(server);
  const t = typeof tool === "string" ? tool : "";
  if (!s || t === "") return null;
  if (s === LOCAL_SERVER) {
    const parts = splitGroup(t);
    return parts && LOCAL_GROUPS.includes(parts[0]) ? t : null;
  }
  return `${GROUP_OF_SERVER.get(s)}_${t}`;
}

/**
 * `{ group, server, tool }` for a unified name (bare, or the full `mcp__playdreams__` tool id), or
 * null for any name outside the unified surface. `tool` is the upstream server's own tool name.
 */
export function fromUnified(name) {
  if (typeof name !== "string") return null;
  const bare = name.startsWith(TOOL_ID) ? name.slice(TOOL_ID.length) : name;
  if (bare.startsWith("mcp__")) return null;
  const parts = splitGroup(bare);
  if (!parts) return null;
  const [group, rest] = parts;
  if (LOCAL_GROUPS.includes(group)) return { group, server: LOCAL_SERVER, tool: bare };
  const server = Object.hasOwn(UNIFIED_GROUPS, group) ? UNIFIED_GROUPS[group] : null;
  return server ? { group, server, tool: rest } : null;
}

/**
 * An MCP tool id `mcp__<server>__<tool>` → `{ server, tool }` (`__` separates; single `_` stay).
 * A `playdreams` id maps back through fromUnified to its upstream server and tool and adds
 * `via: "playdreams"`; the local groups and unknown names keep server `playdreams`. Else null.
 */
export function parseToolId(name) {
  if (typeof name !== "string" || !name.startsWith("mcp__")) return null;
  const parts = name.split("__").filter(Boolean);
  if (parts.length < 3) return null;
  const server = parts[1];
  const tool = parts.slice(2).join("__");
  if (server !== LOCAL_SERVER) return { server, tool };
  const u = fromUnified(tool);
  return { server: u?.server ?? server, tool: u?.tool ?? tool, via: LOCAL_SERVER };
}
