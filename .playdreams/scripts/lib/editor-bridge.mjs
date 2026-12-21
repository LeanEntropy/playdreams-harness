// editor-bridge — the ONE resolver for the optional engine editor bridge (an MCP server that talks to
// a running editor). WHICH bridge a project uses is a setting, and every bridge is DATA: an adapter
// JSON file. No code path names a bridge, so one can be dropped or swapped with no harness change.
//
// Setting (config.json `editorBridge`):
//   absent              the engine's default adapter (`"default": true`) — the behaviour before it
//   "none" (or null)    no bridge: nothing composed, detected, installed or port-checked
//   "<id>" / {id:"<id>"} that adapter; an unknown id, or one for another engine, is a compose error
// Adapters: shipped at .playdreams/engines/<engine>/editor-bridges/<id>.json (harness-owned); the
// project's own at .playdreams/editor-bridges/<id>.json (project-owned; wins on the same id).
// Adapter keys: id, engine, default?, label?, summary? (install next-steps line), owner? (the role
// a skill gap against it routes to), toolPrefix?, mcpServers {exactly one server},
// port? {env[], default, processMatch[]}, tool? (a tool-registry entry; `uses` is derived),
// legacyEntry? {args, env} (the pre-split launch form the mcp-external migration recognises).
// Zero deps; every read is best-effort (a missing or malformed adapter contributes nothing).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

export const BRIDGE_NONE = "none";
export const USER_BRIDGES_REL = ".playdreams/editor-bridges";
export const shippedBridgesRel = (engine) => `.playdreams/engines/${engine}/editor-bridges`;
const ID = /^[a-z0-9][a-z0-9._-]*$/;

const listDir = (fsLike, dir) => {
  try {
    return fsLike.readdirSync(dir).map(String).sort();
  } catch {
    return [];
  }
};
const readJson = (fsLike, p) => {
  try {
    return JSON.parse(String(fsLike.readFileSync(p, "utf8")).replace(/^﻿/, ""));
  } catch {
    return null;
  }
};

/** The adapter with its one server name as `server`, or null when it is malformed. */
export function validAdapter(a) {
  if (!a || typeof a !== "object" || !ID.test(String(a.id)) || !ID.test(String(a.engine)))
    return null;
  const names = Object.keys(a.mcpServers ?? {});
  const entry = a.mcpServers?.[names[0]];
  if (names.length !== 1 || !entry || typeof entry !== "object" || Array.isArray(entry))
    return null;
  return { ...a, server: names[0] };
}

/** Every adapter under `root`: shipped (per engine dir) first, then the project's own. */
export function readBridgeAdapters(root, { fsLike = nodeFs } = {}) {
  const byId = new Map();
  const load = (rel) => {
    for (const f of listDir(fsLike, nodePath.join(root, rel))) {
      if (!f.endsWith(".json")) continue;
      const a = validAdapter(readJson(fsLike, nodePath.join(root, rel, f)));
      if (a) byId.set(a.id, { ...a, source: `${rel}/${f}` });
    }
  };
  for (const engine of listDir(fsLike, nodePath.join(root, ".playdreams", "engines")))
    if (ID.test(engine)) load(shippedBridgesRel(engine));
  load(USER_BRIDGES_REL);
  return [...byId.values()];
}

/** config `editorBridge` → undefined (absent: the engine default) | null (none) | "<id>". */
export function bridgeSettingOf(config) {
  if (!config || !Object.hasOwn(config, "editorBridge")) return undefined;
  const v = config.editorBridge;
  if (v === null || v === BRIDGE_NONE) return null;
  const id = typeof v === "string" ? v : v && typeof v === "object" ? v.id : undefined;
  if (id === BRIDGE_NONE || id === null) return null;
  return typeof id === "string" ? id : String(id);
}

/** The engine's default adapter id, or null. */
export const defaultBridgeId = (adapters, engine) =>
  (adapters ?? []).find((a) => a.engine === engine && a.default === true)?.id ?? null;

/** The active bridge: { id, adapter } (id null = none), plus `error` when the setting is unusable. */
export function resolveBridge(config, adapters, engine = config?.engine ?? null) {
  const setting = bridgeSettingOf(config);
  if (setting === null) return { id: null, adapter: null };
  const id = setting === undefined ? defaultBridgeId(adapters, engine) : setting;
  if (!id) return { id: null, adapter: null };
  const adapter = (adapters ?? []).find((a) => a.id === id) ?? null;
  const fix = `set editorBridge in .playdreams/config.json to "${BRIDGE_NONE}" or an adapter id, or add ${USER_BRIDGES_REL}/${id}.json`;
  if (!ID.test(id) || !adapter)
    return { id, adapter: null, error: `editorBridge "${id}" has no adapter — ${fix}` };
  if (adapter.engine !== engine)
    return {
      id,
      adapter: null,
      error: `editorBridge "${id}" is a ${adapter.engine} bridge, this project's engine is ${engine ?? "(none)"} — ${fix}`,
    };
  return { id, adapter };
}

/**
 * `composed` minus every adapter's server, plus the active adapter's. Dropping all of them first
 * means a bridge entry left in an older engine fragment can never outlive "none" or a swap.
 */
export function withEditorBridge(composed, adapters, active) {
  const all = { ...(composed?.mcpServers ?? {}) };
  for (const a of adapters ?? []) delete all[a.server];
  if (active) all[active.server] = active.mcpServers[active.server];
  return { ...composed, mcpServers: all };
}

// The tree this module runs from (.playdreams/scripts/lib → the project root): what an installed
// harness actually ships, plus the project's own adapters. Read once per process.
const HERE_ROOT = nodePath.resolve(
  nodePath.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
let installed;
/** The adapters of the tree this module belongs to (cached). */
export const installedAdapters = () => {
  installed ??= readBridgeAdapters(HERE_ROOT);
  return installed;
};

/** The active bridge of the project at `root` (default: this tree). Never throws. */
export function projectBridge(root = HERE_ROOT, { fsLike = nodeFs } = {}) {
  const config = readJson(fsLike, nodePath.join(root, ".playdreams", "config.json"));
  const adapters = root === HERE_ROOT ? installedAdapters() : readBridgeAdapters(root, { fsLike });
  return resolveBridge(config, adapters);
}
