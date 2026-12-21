import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EnvConfigError, resolveEnv } from "./lib/env-layers.mjs";
import { HTTP_SYNC_ALLOW } from "./lib/mcp-sync-policy.mjs";
import { isPdKey, PD_KEY_VAR } from "./lib/pd-key-file.mjs";
import { fixLine } from "./lib/pd-key-reasons.mjs";
import { resolvePdKey } from "./lib/pd-key-resolve.mjs";
import { assertPdOrigin, isPdOrigin } from "./lib/pd-origins.mjs";
import { authEnvOf, readUpstreams } from "./playdreams-mcp/hosted-support.mjs";

// Claude Code `headersHelper` for the HOSTED (HTTP) MCP servers: prints the server's auth header as
// a JSON object on stdout, the token read through the harness's ONE resolver (lib/env-layers.mjs).
//
//   node .playdreams/scripts/mcp-headers.mjs --token PLAYDREAMS_MCP_TOKEN
//
// WHY: Claude Code fills `${VAR}` in .mcp.json from real OS env vars only, never from `.env`, so on
// a box whose tokens live only in `.env` or the publisher file the servers connected
// unauthenticated and their tools silently vanished. Claude Code runs this helper (from the project
// dir, in a shell, 10 s limit) on every connect and on a 401/403 retry, and its header overrides
// the static `headers` entry of the same name.
//
// PRECEDENCE (the resolver's): project .env > .env.local > the main checkout's pair (worktree) >
// the publisher file named by PUBLISHER_ENV_FILE > the OS env. Claude Code strips credential-named
// vars (…TOKEN…) from a project helper's environment, so the OS layer is normally invisible here;
// with no file value the helper prints `{}` and the static `Bearer ${VAR}` header — expanded by
// Claude Code from the OS env — is what is sent. Either way the documented order holds.
//
// NEVER FAILS THE CONNECTION: any problem prints `{}` (exit 0) plus ONE stderr line naming the var
// and the fix — never the value. Only the allowlisted hosted-token names are served, plus the own
// `auth.env` var a custom upstream in hosted-upstreams.json declares.
//
// DESTINATION PIN (plan §10), FAIL CLOSED: the PD key (or the old token) is served only when the
// server's URL is known and canonical. The URL is CLAUDE_CODE_MCP_SERVER_URL, which Claude Code sets
// for every headersHelper run; else the composed .mcp.json entry named by
// CLAUDE_CODE_MCP_SERVER_NAME; with neither, nothing is served. A custom var holding a PD-shaped
// value is refused too. mcp-build refuses a non-canonical PD-key entry before it ever runs.

export const HELPER_SCRIPT = ".playdreams/scripts/mcp-headers.mjs";
const HELPER_RE = /mcp-headers\.mjs["']?\s+--token\s+["']?([A-Za-z_]\w*)/;

/** The token var a server's headersHelper asks this helper for, or null. */
export function helperTokenVar(server) {
  const cmd = typeof server?.headersHelper === "string" ? server.headersHelper : "";
  return cmd.match(HELPER_RE)?.[1] ?? null;
}

// The URL the header would go to: Claude Code's CLAUDE_CODE_MCP_SERVER_URL, else the url of the
// composed .mcp.json entry CLAUDE_CODE_MCP_SERVER_NAME names, else null (unknown).
function serverUrl(root, osEnv) {
  if (osEnv.CLAUDE_CODE_MCP_SERVER_URL) return osEnv.CLAUDE_CODE_MCP_SERVER_URL;
  const name = osEnv.CLAUDE_CODE_MCP_SERVER_NAME;
  if (!name || !root) return null;
  try {
    const url = JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8"))?.mcpServers?.[name]?.url;
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
}

// The own credential vars the project's custom (non-canonical) upstreams declare.
const customAuthVars = (root) =>
  root
    ? readUpstreams(root)
        .filter((u) => !isPdOrigin(u.url))
        .map(authEnvOf)
        .filter(Boolean)
    : [];

export function parseHelperArgs(argv, { root } = {}) {
  const i = argv.indexOf("--token");
  const name = i === -1 ? null : argv[i + 1];
  if (!name || name.startsWith("--")) throw new Error("usage: mcp-headers.mjs --token <VAR>");
  const allowed = [...HTTP_SYNC_ALLOW, ...customAuthVars(root)];
  if (!allowed.includes(name))
    throw new Error(`${name} is not a hosted MCP token (allowed: ${allowed.join(", ")})`);
  return { name };
}

// Resolver layer name -> the report's source label. Values never leave this function.
export function sourceLabel(layer) {
  if (!layer) return "missing";
  if (layer === "os") return "os";
  if (layer === "publisher") return "publisher";
  return "env-file";
}

const quiet = (resolver) => (o) => resolver({ ...o, warn: () => {} });

// PLAYDREAMS_MCP_TOKEN resolves through resolvePdKey (OD-12 order, first PD key wins).
function pdKeyOf({ root, osEnv, resolver = resolveEnv, keyFile }) {
  return resolvePdKey({
    root,
    osEnv,
    resolver: quiet(resolver),
    ...(keyFile ? { keyFile } : {}),
  });
}

/**
 * Where `name` resolves from — names only, never a value. PLAYDREAMS_MCP_TOKEN: the PD key's
 * source (env | .env | publisher | user-file), else `legacy` (an old token is in use) or `missing`,
 * plus `legacySource`. Any other name: os | env-file | publisher | missing.
 */
export function tokenSource(
  name,
  { root, osEnv = process.env, resolver = resolveEnv, keyFile } = {},
) {
  if (name === PD_KEY_VAR) {
    const k = pdKeyOf({ root, osEnv, resolver, keyFile });
    const source = k.key ? k.source : k.legacy ? "legacy" : "missing";
    return { source, legacySource: k.key ? null : k.legacySource, error: k.error };
  }
  try {
    const r = resolver({ root, osEnv, warn: () => {} });
    const v = r.env[name];
    return { source: v ? sourceLabel(r.sources[name]) : "missing", error: null };
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    return { source: osEnv[name] ? "os" : "missing", error: e.message };
  }
}

// The headers object for one token. `osEnv` is the helper's own environment (credential vars
// already stripped by Claude Code); a value it still carries is honoured at the OS layer's rank.
// PLAYDREAMS_MCP_TOKEN: a PD key found anywhere is served (even one pd-auth would reject — its 401
// carries the fix; this helper makes no network call); an old token only when no key exists.
export function buildHeaders(
  name,
  { root, osEnv = process.env, resolver = resolveEnv, keyFile } = {},
) {
  if (name === PD_KEY_VAR) {
    const target = serverUrl(root, osEnv);
    if (!target)
      return {
        headers: {},
        note: "[mcp-headers] refused: the server URL is unknown (no CLAUDE_CODE_MCP_SERVER_URL), so no PlayDreams key is served.",
      };
    try {
      assertPdOrigin(target);
    } catch (e) {
      return { headers: {}, note: `[mcp-headers] ${e.message}.` };
    }
    const k = pdKeyOf({ root, osEnv, resolver, keyFile });
    const err = k.error ? ` (${k.error})` : "";
    if (k.key)
      return { headers: { Authorization: `Bearer ${k.key}` }, note: null, source: k.source };
    if (k.legacy)
      return {
        headers: { Authorization: `Bearer ${k.legacy}` },
        note: `[mcp-headers] no PD key in any source — serving the old asset-bank token${err}. Fix: ${fixLine("missing")}`,
        source: "legacy",
      };
    return { headers: {}, note: `[mcp-headers] no PD key${err}. Fix: ${fixLine("missing")}` };
  }
  let r;
  try {
    r = resolver({ root, osEnv, warn: () => {} });
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    return { headers: {}, note: `[mcp-headers] ${e.message} — ${name} not served from env files` };
  }
  const value = r.env[name];
  if (!value)
    return {
      headers: {},
      note: `[mcp-headers] ${name} is not in .env or the publisher file — falling back to the static header (OS env). Fix: add ${name}=… to .env`,
    };
  if (isPdKey(value))
    return {
      headers: {},
      note: `[mcp-headers] ${name} holds a PlayDreams key, which goes only to PlayDreams origins: not served.`,
    };
  return { headers: { Authorization: `Bearer ${value}` }, note: null, source: r.sources[name] };
}

// preflight: one line per hosted server — which token, and where it resolves from. Never a value.
export function hostedTokenLines(mcpJson, { root, osEnv = process.env, resolver, keyFile } = {}) {
  const lines = [];
  for (const [server, s] of Object.entries(mcpJson?.mcpServers ?? {})) {
    if (s?.type !== "http" && s?.type !== "sse") continue;
    const name = helperTokenVar(s);
    if (!name) continue;
    if (name === PD_KEY_VAR) {
      const t = tokenSource(name, { root, osEnv, resolver, keyFile });
      const keyed = t.source !== "legacy" && t.source !== "missing";
      const old =
        t.source === "legacy" ? ` (old asset-bank token from ${t.legacySource} in use)` : "";
      const fix = keyed ? "" : ` — Fix: ${fixLine("missing")}`;
      const error = t.error ? ` (${t.error})` : "";
      lines.push(
        `hosted MCP ${server}: PD key from ${keyed ? t.source : "missing"}${old}${fix}${error}`,
      );
      continue;
    }
    const { source, error } = tokenSource(name, { root, osEnv, resolver });
    const fix = source === "missing" ? ` — add ${name}=… to .env (or the publisher file)` : "";
    lines.push(`hosted MCP ${server}: ${name} from ${source}${fix}${error ? ` (${error})` : ""}`);
  }
  return lines;
}

export function runHelper({
  argv = process.argv.slice(2),
  root,
  osEnv = process.env,
  stdout = process.stdout,
  stderr = process.stderr,
  resolver,
  keyFile,
} = {}) {
  let headers = {};
  try {
    const { name } = parseHelperArgs(argv, { root });
    const r = buildHeaders(name, { root, osEnv, resolver, keyFile });
    headers = r.headers;
    if (r.note) stderr.write(`${r.note}\n`);
  } catch (e) {
    stderr.write(`[mcp-headers] ${e.message}\n`);
  }
  stdout.write(JSON.stringify(headers));
  return headers;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(resolve(entry)).href) {
  // The project root from this file's location, never the cwd — a helper run from anywhere
  // still reads this project's .env.
  runHelper({ root: resolve(dirname(fileURLToPath(import.meta.url)), "..", "..") });
}
