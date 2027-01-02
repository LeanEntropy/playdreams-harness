// The names of the PlayDreams MCP servers: older spellings that the design knowledge still uses, and the
// group prefix each server's tools have on the one local `playdreams` server.
export const RENAMED = Object.freeze({
  "game-design-knowledge": "pd-game-design-knowledge",
  "pd-gdk": "pd-game-design-knowledge",
  "asset-bank": "pd-asset-bank",
  templates: "pd-code-templates",
  "godot-game-engineering": "pd-godot-engineering",
});
// Each pd- server's tools move to the one local
// `playdreams` server under a group prefix — `mcp__pd-asset-bank__search_assets` becomes
// `mcp__playdreams__assets_search_assets`. lib/pd-tool-names.mjs derives its reversible map from it.
export const UNIFIED_SERVER = "playdreams";
export const TOOL_RENAMED = Object.freeze({
  "pd-godot-engineering": "godot_",
  "pd-game-design-knowledge": "gdk_",
  "pd-asset-bank": "assets_",
  "pd-code-templates": "templates_",
});
// The unified prefix of a server name in any spelling (old name, `_` for `-`), else null.
export function unifiedPrefixOf(server) {
  const dashed = String(server ?? "").replaceAll("_", "-");
  return TOOL_RENAMED[RENAMED[dashed] ?? dashed] ?? null;
}
export const GDK_NEW = "pd-game-design-knowledge";
