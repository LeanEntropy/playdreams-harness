// Engine-conditional .mcp.json composer.
// .mcp.json is COMPOSED, not hand-authored: it = .playdreams/mcp-base.json (the
// engine-agnostic servers) + .playdreams/engines/<engine>/mcp.json (the active
// engine's server) + the active editor bridge (lib/editor-bridge.mjs: the `editorBridge`
// setting over adapter data) + the project's mcp-user.json. The engine comes from
// .playdreams/config.json. PlayDreams tools all come from the one `playdreams` server.
//
// Driven by /select-engine (the only place the engine changes). MCP changes load
// at Claude Code startup, so a restart is required after recomposing.
//
// composeMcp is pure + unit-tested; the CLI writes/checks .mcp.json. Zero deps.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import {
  CODEX_SKIPPED_LINE,
  CODEX_TRUST_HINT,
  codexChangeLine,
  codexEntryFor,
  syncCodexConfig,
} from "./lib/codex-mcp-config.mjs";
import { readBridgeAdapters, resolveBridge, withEditorBridge } from "./lib/editor-bridge.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { profileDir, profileOf } from "./lib/install-profile.mjs";
import { unifiedPrefixOf } from "./lib/mcp-renamed.mjs";
import { overlayUserServers, readUserServers } from "./lib/mcp-user.mjs";
import { PD_KEY_VAR } from "./lib/pd-key-file.mjs";
import { isPdOrigin } from "./lib/pd-origins.mjs";
import { repoRoot } from "./paths.mjs";

// Engine-agnostic base first, then the engine fragment (engine keys win on clash). A fragment
// may list `base: [names]` to keep ONLY those base servers (web drops the Godot/Unity-only ones);
// without `base` every base server is kept. The unified `playdreams` server is the only layout: a
// pd-* (or pre-rename) server it serves is always dropped, so no input composes the old per-server
// layout again; third-party entries stay.
export function composeMcp(base, engineFragment) {
  const keep = engineFragment?.base;
  const baseServers = Object.entries(base?.mcpServers ?? {}).filter(
    ([name]) => !Array.isArray(keep) || keep.includes(name),
  );
  const all = { ...Object.fromEntries(baseServers), ...(engineFragment?.mcpServers ?? {}) };
  for (const name of Object.keys(all)) if (unifiedPrefixOf(name)) delete all[name];
  return { mcpServers: all };
}

// A server entry may list `requiresEnv: [VAR, …]`: it composes only when every VAR has a value, and
// the key never reaches .mcp.json. A server that cannot start without its key (Framelink without
// FIGMA_PAT) then neither launches nor shows as "failed to connect". Set the key, rerun mcp-build.
export function applyEnvRequirements(composed, hasVar) {
  const servers = {};
  const dropped = [];
  for (const [name, entry] of Object.entries(composed?.mcpServers ?? {})) {
    if (!Array.isArray(entry?.requiresEnv)) {
      servers[name] = entry;
      continue;
    }
    const { requiresEnv, ...rest } = entry;
    if (requiresEnv.every((v) => hasVar(v))) servers[name] = rest;
    else dropped.push(name);
  }
  return { config: { ...composed, mcpServers: servers }, dropped };
}

// The values the env shim would see: the project env files (and publisher file) over the OS env.
// Presence only is used. A broken env file never stops composing: the OS env alone decides then.
function projectEnv(root, fsLike) {
  try {
    return resolveEnv({ root, fs: fsLike, warn: () => {} }).env;
  } catch {
    return { ...process.env };
  }
}

export const MCP_FRAGMENT_PENDING = "MCP_FRAGMENT_PENDING";
export const MCP_PD_KEY_ORIGIN = "MCP_PD_KEY_ORIGIN";

// Destination pin (plan §10): an entry that could send the PD key must point at a canonical
// PlayDreams URL, else the build throws, coded MCP_PD_KEY_ORIGIN, naming the servers. "Could send":
// ANY headersHelper that runs mcp-headers.mjs (any path, case or argument form), unless it is
// exactly `… mcp-headers.mjs --token <OWN_VAR>` with no shell syntax (a custom upstream's own
// credential); or any header value referencing the PD var (${VAR}, ${VAR:-x}, $VAR, ${ VAR }).
const HELPER_RUN = /mcp-headers\.mjs/i;
const OWN_VAR = /^[A-Z][A-Z0-9_]{0,63}$/;
const PD_REF = new RegExp(`\\$\\{?\\s*${PD_KEY_VAR}(?![A-Za-z0-9_])`);
function helperMaySendPdKey(cmd) {
  if (typeof cmd !== "string" || !HELPER_RUN.test(cmd)) return false;
  if (/[;&|`$<>()\r\n]/.test(cmd)) return true;
  const at = cmd.search(HELPER_RUN) + "mcp-headers.mjs".length;
  const args = cmd.slice(at).replace(/^["']/, "").trim().split(/\s+/).filter(Boolean);
  const name = args[1]?.replace(/^["']|["']$/g, "");
  return !(args.length === 2 && args[0] === "--token" && OWN_VAR.test(name) && name !== PD_KEY_VAR);
}
export function assertPdKeyDestinations(composed) {
  const bad = Object.entries(composed?.mcpServers ?? {})
    .filter(([, s]) => {
      const viaHeader = Object.values(s?.headers ?? {}).some(
        (v) => typeof v === "string" && PD_REF.test(v),
      );
      return (helperMaySendPdKey(s?.headersHelper) || viaHeader) && !isPdOrigin(s?.url);
    })
    .map(([name]) => name);
  if (!bad.length) return;
  const err = new Error(
    `${bad.join(", ")}: the PlayDreams key goes only to PlayDreams origins; point the entry at a canonical URL or give it its own credential`,
  );
  err.code = MCP_PD_KEY_ORIGIN;
  throw err;
}
const BASE_REL = ".playdreams/mcp-base.json";

// The one line every caller prints for a pending fragment sidecar.
export function pendingFragmentLine(pending) {
  return `resolve ${pending.join(" and ")} first (node .playdreams/scripts/resolve-sidecars.mjs), then run node .playdreams/scripts/mcp-build.mjs`;
}

// Read config + base + the active engine's fragment, return the composed config.
// A fragment with a <fragment>.harness-new beside it is mid-update: composing it would mix an OLD
// base with a NEW engine fragment (or vice versa) into an unusable .mcp.json. Refuse with a coded
// error instead — old updaters load THIS file from the fetched tree and swallow throws, so the
// refusal reaches them with no updater change.
// `env` overrides the resolved project env (tests); `dropped` collects the servers requiresEnv removed.
export function buildMcpConfig({ fsLike = nodeFs, root = ".", env = null, dropped = [] } = {}) {
  const composed = composeSources({ fsLike, root });
  const vars = env ?? projectEnv(root, fsLike);
  const gated = applyEnvRequirements(
    composed,
    (v) => typeof vars[v] === "string" && vars[v] !== "",
  );
  dropped.push(...gated.dropped);
  assertPdKeyDestinations(gated.config);
  return gated.config;
}

// Every source composed (base + engine/profile fragment + editor bridge + mcp-user.json), BEFORE
// requiresEnv is applied: the servers a key could turn on. Same refusals as buildMcpConfig.
export function composeSources({ fsLike = nodeFs, root = "." } = {}) {
  const read = (p) => JSON.parse(fsLike.readFileSync(nodePath.join(root, p), "utf8"));
  const config = read(".playdreams/config.json");
  const engine = config.engine;
  // A named install profile (art) composes from its own fragment, with no engine.
  const profile = profileOf(config);
  if (!engine && profile === "full") throw new Error("config.json has no `engine`");
  const fragRel =
    profile === "full"
      ? `.playdreams/engines/${engine}/mcp.json`
      : `${profileDir(profile)}/mcp.json`;
  if (!fsLike.existsSync(nodePath.join(root, fragRel)))
    throw new Error(
      `no MCP fragment for ${profile === "full" ? `engine "${engine}"` : `profile "${profile}"`} at ${fragRel}`,
    );
  const pending = [BASE_REL, fragRel]
    .map((rel) => `${rel}.harness-new`)
    .filter((rel) => fsLike.existsSync(nodePath.join(root, rel)));
  if (pending.length) {
    const err = new Error(pendingFragmentLine(pending));
    err.code = MCP_FRAGMENT_PENDING;
    err.pending = pending;
    throw err;
  }
  let composed = composeMcp(read(BASE_REL), read(fragRel));
  // The editor bridge is a setting (config.json `editorBridge`) resolved against adapter data.
  if (profile === "full") {
    const adapters = readBridgeAdapters(root, { fsLike });
    const bridge = resolveBridge(config, adapters, engine);
    if (bridge.error) throw new Error(bridge.error);
    composed = withEditorBridge(composed, adapters, bridge.adapter);
  }
  // The project's own servers (.playdreams/mcp-user.json) compose last: a same-name entry wins,
  // and `"<name>": null` removes a composed server. requiresEnv applies to user entries too.
  return overlayUserServers(composed, readUserServers(root, { fsLike }));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const root = repoRoot(import.meta.url);
  let composed;
  const dropped = [];
  try {
    composed = buildMcpConfig({ root, dropped });
  } catch (e) {
    if (e.code !== MCP_FRAGMENT_PENDING && e.code !== MCP_PD_KEY_ORIGIN) throw e;
    console.error(`[mcp] ${e.message}`);
    process.exit(1);
  }
  const out = JSON.stringify(composed, null, 2) + "\n";
  const target = nodePath.join(root, ".mcp.json");
  const config = JSON.parse(
    nodeFs.readFileSync(nodePath.join(root, ".playdreams/config.json"), "utf8"),
  );
  const engine = config.engine ?? `profile ${profileOf(config)}`;
  // The Codex project config follows the composed layout (plan decision 10): [mcp_servers.playdreams].
  const codex = syncCodexConfig(root, composed, { check: process.argv.includes("--check") });
  if (process.argv.includes("--check")) {
    if (!codex.inSync) {
      console.error(
        "[mcp] --check FAILED: .codex/config.toml [mcp_servers.playdreams] does not match the composed layout. Run mcp-build.mjs.",
      );
      process.exit(1);
    }
    const cur = nodeFs.existsSync(target)
      ? nodeFs.readFileSync(target, "utf8").replace(/\r\n/g, "\n")
      : "";
    if (cur === out) {
      console.log(`[mcp] .mcp.json in sync (engine: ${engine})`);
      process.exit(0);
    }
    console.error(
      `[mcp] --check FAILED: .mcp.json out of sync with mcp-base + engines/${engine}/mcp.json. Run mcp-build.mjs.`,
    );
    process.exit(1);
  }
  nodeFs.writeFileSync(target, out);
  console.log(
    `[mcp] wrote .mcp.json for engine "${engine}" (${Object.keys(composed.mcpServers).length} servers)`,
  );
  for (const name of dropped)
    console.log(
      `[mcp] ${name} left out: its key is not set (requiresEnv in its entry). Set it, then rerun mcp-build.mjs.`,
    );
  if (codex.wrote) {
    console.log(codexChangeLine(composed));
    if (codexEntryFor(composed)) console.log(`[mcp] ${CODEX_TRUST_HINT}`);
  } else if (codex.skipped) console.log(CODEX_SKIPPED_LINE);
}
