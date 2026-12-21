// What `mcp-env-doctor --fix` may persist machine-wide (OD2). MCP clients expand ${VAR} in .mcp.json
// from the REAL OS env only, so an HTTP server's token must be an OS var. Only the publisher-class
// HTTP token qualifies: it is identical in every project, so a machine-wide value cannot clash. Project-scoped vars (UNITY_MCP_URL/TOKEN — one per editor) are REFUSED; the per-session
// path is `env-run --only <VARS> -- claude`. Pure: names and buckets, never values.
import { classOf } from "./env-keys.mjs";

const isBlank = (v) => v === undefined || v === null || v === "";
export const HTTP_SYNC_ALLOW = Object.freeze(["PLAYDREAMS_MCP_TOKEN"]);

// Buckets: sync (in .env, not OS env → persist), collisions (OS value differs → needs --force),
// skippedShim (the shim delivers them per-project), missing (nowhere), refused (not allowlisted).
export function planSync(classified, dotEnv = {}, osEnv = {}) {
  const plan = {
    sync: [],
    collisions: [],
    skippedShim: [],
    skippedHelper: [],
    missing: [],
    refused: [],
  };
  for (const v of classified) {
    if (v.transport === "stdio-shim") {
      plan.skippedShim.push(v.name);
      continue;
    }
    // A headersHelper reads it from .env / the publisher file on every connect: nothing to persist.
    if (v.transport === "http-helper") {
      plan.skippedHelper.push(v.name);
      continue;
    }
    if (!HTTP_SYNC_ALLOW.includes(v.name) || classOf(v.name) !== "publisher") {
      plan.refused.push({
        name: v.name,
        reason: `${v.name} is ${classOf(v.name)}-scoped and is never persisted machine-wide — start Claude Code with: node .playdreams/scripts/env-run.mjs --only ${v.name} -- claude`,
      });
      continue;
    }
    const inEnv = !isBlank(dotEnv[v.name]);
    const inOs = !isBlank(osEnv[v.name]);
    const target = { name: v.name, servers: v.servers };
    if (!inEnv) {
      if (!inOs) plan.missing.push(v.name);
      continue;
    }
    if (!inOs) plan.sync.push(target);
    else if (dotEnv[v.name] !== osEnv[v.name]) plan.collisions.push(target);
  }
  return plan;
}

// How to undo a --fix. Names only.
export const removalCommands = (names, platform) =>
  names.map((n) =>
    platform === "win32"
      ? `reg delete HKCU\\Environment /v ${n} /f`
      : `remove the line "export ${n}=…" from your shell profile`,
  );
