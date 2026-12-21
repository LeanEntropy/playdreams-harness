// mcp-explicit-removals — servers the USER removed on purpose, which mcp-resolve drops instead of
// carrying forward for review: a `"<name>": null` entry in .playdreams/mcp-user.json, and every
// editor-bridge server other than the active one once config.json sets `editorBridge` explicitly
// ("none" or another adapter). An absent setting removes nothing: a stray bridge entry then stays a
// reviewed leftover (e.g. a wrong-engine one), exactly as before. Best-effort reads, never throws.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { bridgeSettingOf, readBridgeAdapters, resolveBridge } from "./editor-bridge.mjs";
import { readUserServers } from "./mcp-user.mjs";

/** The server names the project removed explicitly, sorted. */
export function explicitRemovals(root, { fsLike = nodeFs } = {}) {
  const out = new Set();
  try {
    for (const [name, entry] of Object.entries(readUserServers(root, { fsLike })))
      if (entry === null) out.add(name);
  } catch {
    /* a broken user file is mcp-build's error to report, not this one's */
  }
  let config = null;
  try {
    const p = nodePath.join(root, ".playdreams", "config.json");
    config = JSON.parse(String(fsLike.readFileSync(p, "utf8")).replace(/^﻿/, ""));
  } catch {
    config = null;
  }
  if (bridgeSettingOf(config) !== undefined) {
    const adapters = readBridgeAdapters(root, { fsLike });
    const active = resolveBridge(config, adapters).adapter;
    for (const a of adapters) if (a.server !== active?.server) out.add(a.server);
  }
  return [...out].sort();
}

/** A resolve result minus the explicitly removed servers it would have preserved. */
export function dropExplicitRemovals(result, removals) {
  const gone = new Set(removals);
  const dropped = result.preserved.filter((n) => gone.has(n));
  if (!dropped.length) return { ...result, dropped };
  const mcpServers = { ...(result.resolved?.mcpServers ?? {}) };
  for (const n of dropped) delete mcpServers[n];
  return {
    ...result,
    resolved: { ...result.resolved, mcpServers },
    preserved: result.preserved.filter((n) => !gone.has(n)),
    dropped,
  };
}

/** The one line telling the user what their own setting removed. */
export const droppedLine = (dropped) =>
  `[mcp-resolve] removed as you set it (mcp-user.json null / config.json editorBridge): ${dropped.join(", ")}`;
