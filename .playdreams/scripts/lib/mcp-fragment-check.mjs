import nodeFs from "node:fs";
import { join } from "node:path";
import { buildMcpConfig, MCP_FRAGMENT_PENDING } from "../mcp-build.mjs";

// mcp-resolve's view of the FRAGMENTS, not just the sidecar: .mcp.json is composed from mcp-base.json
// + the engine fragment, so a change that lives in a fragment (or a fragment still mid-update) must
// be reported even when no .mcp.json.harness-new exists — and a sidecar composed from a stale mix
// must never be adopted.

export const BUILD_LINE = "run: node .playdreams/scripts/mcp-build.mjs";
const P = "[mcp-resolve]";
const names = (cfg) => Object.keys(cfg?.mcpServers ?? {}).sort();

// Returns null when the fragments have nothing to add (the caller proceeds as before), else
// { ok, kind, lines }. Fragments that cannot be composed for any other reason (no config, no
// fragment) yield null: an advisory check never blocks a reconcile it cannot judge.
export function fragmentVerdict({ root, fsLike = nodeFs, sidecar = null }) {
  let composed;
  try {
    composed = buildMcpConfig({ fsLike, root });
  } catch (e) {
    if (e.code === MCP_FRAGMENT_PENDING)
      return { ok: false, kind: "pending", lines: [`${P} ${e.message}`] };
    return null;
  }
  if (sidecar) {
    const s = names(sidecar);
    const c = names(composed);
    if (s.join("\n") === c.join("\n")) return null;
    return {
      ok: false,
      kind: "stale",
      lines: [
        `${P} STALE: .mcp.json.harness-new does not match what the current fragments compose (sidecar: ${s.join(", ") || "none"}; fragments: ${c.join(", ") || "none"}) — not adopted; ${BUILD_LINE}`,
      ],
    };
  }
  let active = null;
  try {
    active = JSON.parse(fsLike.readFileSync(join(root, ".mcp.json"), "utf8"));
  } catch {
    active = null;
  }
  if (JSON.stringify(active) === JSON.stringify(composed)) return null;
  return {
    ok: true,
    kind: "out-of-sync",
    lines: [
      `${P} .mcp.json differs from mcp-base.json + the engine fragment (no sidecar to adopt) — ${BUILD_LINE}`,
    ],
  };
}
