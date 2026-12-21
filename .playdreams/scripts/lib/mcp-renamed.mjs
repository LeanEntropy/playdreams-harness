// mcp-renamed — the one table of renamed PlayDreams MCP server names, and the gate mcp-resolve
// applies before it writes .mcp.json. Immediate renames move (or drop) the old key at once. The
// design-knowledge server is probe-gated: its old names (the local game-design-knowledge stdio
// server, then the 1.185 pd-gdk entry) stay until this project's migration is done
// (migrations/pd-gdk.mjs: the old entries and directory go only after the new entry's probe passed
// there). Without a recorded state, a pd-gdk entry or the old server directory means "not migrated
// yet". An old entry is never dropped while its replacement is absent.
import nodeFs from "node:fs";
import { join } from "node:path";

export const RENAMED = Object.freeze({
  "game-design-knowledge": "pd-game-design-knowledge",
  "pd-gdk": "pd-game-design-knowledge",
  "asset-bank": "pd-asset-bank",
  templates: "pd-code-templates",
  "godot-game-engineering": "pd-godot-engineering",
});
// Tool-level renames (Phase 4, decision 4): each pd- server's tools move to the one local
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
export const GDK_OLD = Object.freeze(["game-design-knowledge", "pd-gdk"]);
export const MIGRATIONS_REL = ".playdreams/var/state/migrations.json";
export const OLD_DIR_REL = ".playdreams/mcp-servers/game-design-knowledge";
export const STATE_KEY = "gdkRename";
export const PROBE_KEY = "gdkRenameProbe";

/** The rename state: recorded, else "pending" from the legacy pd-gdk step's pending; else undefined. */
export function gdkRenameState(migrations = {}) {
  if (migrations?.[STATE_KEY] !== undefined) return migrations[STATE_KEY];
  return migrations?.pdGdk === "pending" ? "pending" : undefined;
}

/** Gate `servers` by the rename table and the migration state: { servers, notes }. Pure. */
export function applyRenamed(servers = {}, { state, oldDirPresent = false } = {}) {
  const out = { ...servers };
  const notes = [];
  for (const [from, to] of Object.entries(RENAMED)) {
    if (!(from in out)) continue;
    if (!GDK_OLD.includes(from)) {
      if (!(to in out)) out[to] = out[from];
      delete out[from];
      notes.push(`${from}: renamed to ${to}`);
      continue;
    }
    const keep =
      state === "pending" || (state === undefined && (from === "pd-gdk" || oldDirPresent));
    if (keep) notes.push(`${from}: kept (pending ${to} migration)`);
    else if (to in out) delete out[from];
  }
  return { servers: out, notes };
}

/**
 * Additive permission renames for one parsed settings object: every allow entry
 * `mcp__<old>__<rest>` (dash or underscore spelling) gains `mcp__<new>__<rest>` in the same
 * spelling, and every old name in enabled/disabledMcpjsonServers gains its new name; `extraAllow`
 * entries are appended when missing. With `unified`, every PD tool entry also gains its
 * `mcp__playdreams__<group>_<tool>` name (a whole-server glob gains the whole playdreams server:
 * permissions and frontmatter take no partial globs) and an enabled pd- server enables
 * `playdreams`. Nothing is removed. Pure: { settings, added } — `added` lists every new entry.
 */
export function renameSettings(settings, extraAllow = [], { unified = false } = {}) {
  const added = [];
  const next = { ...settings };
  const under = (s) => s.replaceAll("-", "_");
  const allow = Array.isArray(settings.permissions?.allow) ? settings.permissions.allow : [];
  const out = [...allow];
  const add = (want) => !out.includes(want) && out.push(want) && added.push(want);
  for (const entry of allow) {
    if (typeof entry !== "string") continue;
    for (const [from, to] of Object.entries(RENAMED)) {
      const spellings = [[from, to]];
      if (under(from) !== from) spellings.push([under(from), under(to)]);
      for (const [f, t] of spellings) {
        const prefix = `mcp__${f}__`;
        if (entry.startsWith(prefix)) add(`mcp__${t}__${entry.slice(prefix.length)}`);
      }
    }
    const m = unified ? /^mcp__(.+?)__(.+)$/.exec(entry) : null;
    const group = m && unifiedPrefixOf(m[1]);
    if (group) add(`mcp__${UNIFIED_SERVER}__${m[2] === "*" ? "*" : group + m[2]}`);
  }
  for (const g of extraAllow) add(g);
  if (out.length !== allow.length) next.permissions = { ...settings.permissions, allow: out };
  for (const key of ["enabledMcpjsonServers", "disabledMcpjsonServers"]) {
    const list = settings[key];
    if (!Array.isArray(list)) continue;
    const out = [...list];
    for (const name of list) {
      const to = RENAMED[name];
      if (to && !out.includes(to)) out.push(to) && added.push(to);
      const pd = UNIFIED_SERVER;
      if (unified && key === "enabledMcpjsonServers" && unifiedPrefixOf(name) && !out.includes(pd))
        out.push(pd) && added.push(pd);
    }
    if (out.length !== list.length) next[key] = out;
  }
  return { settings: next, added };
}

/**
 * mcp-resolve's one call: read the project's migration state through `fsLike`, gate the resolved
 * config, and take every renamed, dropped or kept old name out of the PRESERVED list (its note
 * reports it instead).
 */
export function gateRenamed(root, { resolved, preserved }, fsLike = nodeFs) {
  let state;
  try {
    state = gdkRenameState(JSON.parse(fsLike.readFileSync(join(root, MIGRATIONS_REL), "utf8")));
  } catch {
    state = undefined;
  }
  const oldDirPresent = Boolean(fsLike.existsSync(join(root, OLD_DIR_REL)));
  const { servers, notes } = applyRenamed(resolved.mcpServers, { state, oldDirPresent });
  const gated = (n) =>
    n in RENAMED && (!(n in servers) || notes.some((t) => t.startsWith(`${n}:`)));
  return {
    resolved: { ...resolved, mcpServers: servers },
    preserved: preserved.filter((n) => !gated(n)),
    notes,
  };
}
