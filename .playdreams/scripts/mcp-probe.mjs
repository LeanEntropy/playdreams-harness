#!/usr/bin/env node
// mcp-probe — a BOUNDED stdio MCP client that checks a server the harness launches still offers what
// the harness uses. It launches the server through the local-package resolver (process.execPath
// <entry>, under env-child with a tree kill), sends `initialize` with protocol-version negotiation,
// then `notifications/initialized`, then `tools/list` following `nextCursor`. Every step has its own
// timeout inside one overall deadline; stderr is captured up to a cap; the child is ALWAYS killed.
// Checks, each named in the verdict (a probe pass is never a general compatibility claim):
//   probe:init     the server answered initialize with a protocol version this client speaks
//   probe:tools    every tool name the registry lists for the server is present
//   probe:schemas  each listed tool's inputSchema still accepts the arguments the harness sends
//                  (every required property is one the harness sends; each sent arg exists, typed)
//   node .playdreams/scripts/mcp-probe.mjs <tool-id> [--root <dir>] [--tree <dir>] [--json]
// HTTP mode (a hosted server by its SERVER name, an old name read as the new one; checked against
// .playdreams/mcp-contracts/<service>.tools.json, keyed by the hosted service id — CONTRACT_SERVICE;
// probe:schemas is then deep equality with the contract; lib/mcp-probe-http.mjs): selected by an id
// that is not a registry tool, or by --from-base / --entry. Default entry: the project .mcp.json;
// --from-base: the shipped upstream (playdreams-mcp/hosted-upstreams.json); --entry: the given JSON.
//   node .playdreams/scripts/mcp-probe.mjs pd-game-design-knowledge [--from-base | --entry <json>] [--root <dir>] [--json]
// Exit codes follow verdict.mjs: 0 pass, 1 fail, 2 unverifiable (e.g. a mapped key is not set).
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./entrypoint.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { activeTree, resolve as resolvePkg } from "./lib/local-pkg.mjs";
import {
  CHECKS,
  DEFAULTS,
  judge,
  killTree,
  PROTOCOL_VERSIONS,
  probeServer,
  schemaProblems,
} from "./lib/mcp-probe-client.mjs";
import { probeHttp } from "./lib/mcp-probe-http.mjs";
import { RENAMED } from "./lib/mcp-renamed.mjs";
import { readDotEnv, resolveMappings } from "./mcp-env-launch.mjs";
import { buildHeaders, helperTokenVar } from "./mcp-headers.mjs";
import { hostedServerEntry } from "./playdreams-mcp/hosted-support.mjs";
import { TOOLS, toolById } from "./tool-registry.mjs";
import { EXIT } from "./verdict.mjs";

export { CHECKS, DEFAULTS, judge, killTree, PROTOCOL_VERSIONS, probeServer, schemaProblems };

const HERE = fileURLToPath(import.meta.url);

/**
 * How the harness launches a registry npm-mcp server out of `tree`: { ok, args, env, keepEnv } or
 * { ok:false, status, reason } (unverifiable: not installed / a mapped key is not set).
 */
export function launchSpec(
  root,
  id,
  { tree = activeTree(root), osEnv = process.env, fs = nodeFs } = {},
) {
  const t = toolById(id);
  if (!t?.surface?.mcpTools)
    return { ok: false, status: "unverifiable", reason: `${id} is not a probed MCP server` };
  const hit = resolvePkg(t.pkg, t.bin ?? null, { tree, fs });
  if (!hit?.entry || !fs.existsSync(hit.entry))
    return { ok: false, status: "unverifiable", reason: `${t.pkg} is not installed in ${tree}` };
  const maps = Object.entries(t.launch?.map ?? {}).map(([dest, src]) => ({ dest, src }));
  let fileEnv = {};
  try {
    fileEnv = maps.length ? readDotEnv(root) : {};
  } catch {
    /* a broken publisher file: the mapped keys count as unset */
  }
  const { env, missing: unset } = resolveMappings(maps, osEnv, fileEnv);
  // Only a key the server cannot START without blocks the probe (`launch.required`, default: all).
  const required = t.launch?.required ?? maps.map((m) => m.src);
  const missing = unset.filter((m) => required.includes(m.src));
  if (missing.length)
    return {
      ok: false,
      status: "unverifiable",
      reason: `${missing.map((m) => m.src).join(", ")} not set (needed to start ${t.name})`,
    };
  return {
    ok: true,
    version: hit.version,
    args: [hit.entry, ...(t.launch?.args ?? [])],
    env: { ...osEnv, ...(t.launch?.env ?? {}), ...env },
    keepEnv: maps.map((m) => m.dest),
  };
}

/** Probe registry tool `id` from `tree`. Unverifiable (never pass) when it cannot be launched. */
export async function probeTool(root, id, opts = {}) {
  const spec = launchSpec(root, id, opts);
  if (!spec.ok)
    return { status: spec.status, ok: false, checks: {}, failedCheck: null, reason: spec.reason };
  const t = TOOLS[id];
  const v = await probeServer({
    args: spec.args,
    env: spec.env,
    keepEnv: spec.keepEnv,
    cwd: root,
    expectTools: t.surface.mcpTools,
    toolArgs: t.surface.mcpArgs ?? {},
    ...opts.timeouts,
  });
  return { ...v, version: spec.version };
}

/** Synchronous wrapper (a child process) for sync callers such as the mcp-external migration. */
export function probeToolSync(root, id, { tree, timeoutMs = DEFAULTS.deadlineMs + 15_000 } = {}) {
  const r = spawnSync(
    process.execPath,
    [HERE, id, "--root", root, ...(tree ? ["--tree", tree] : []), "--json"],
    {
      encoding: "utf8",
      timeout: timeoutMs,
      harnessChild: true,
      windowsHide: true,
    },
  );
  try {
    return JSON.parse(r.stdout);
  } catch {
    return {
      status: "unverifiable",
      ok: false,
      reason: `probe did not report (${r.error?.message ?? `exit ${r.status}`})`,
    };
  }
}

/**
 * The mcp-external migration's probe hook (validateTree's `probe(root, pkg, hit)`): a registered MCP
 * server must not FAIL; an unverifiable probe (e.g. a key the user has not set) does not hold the
 * migration — the version is the user's existing one, already running before. null: not a server.
 */
export function migrationProbe(root, pkg) {
  const id = Object.keys(TOOLS).find((k) => TOOLS[k].pkg === pkg && TOOLS[k].surface?.mcpTools);
  if (!id) return null;
  const v = probeToolSync(root, id);
  return v.status === "fail"
    ? { ok: false, reason: `probe ${v.reason}` }
    : { ok: true, status: v.status };
}

const readJson = (p) => JSON.parse(nodeFs.readFileSync(p, "utf8"));

// A hosted server's contract is keyed by its SERVICE id (pd-auth's), not its server name.
export const CONTRACT_SERVICE = Object.freeze({ "pd-game-design-knowledge": "pd-gdk" });
export const contractServiceFor = (id) => {
  const server = RENAMED[id] ?? id;
  return CONTRACT_SERVICE[server] ?? server;
};

/**
 * The hosted server entry the probe checks: --entry JSON, a .mcp.json entry, or the shipped upstream
 * (playdreams-mcp/hosted-upstreams.json) the playdreams server forwards to. --from-base skips
 * .mcp.json: no composed layout holds a pd- hosted entry any more.
 */
export function hostedEntry(root, id, { entry = null, fromBase = false } = {}) {
  if (entry) return JSON.parse(entry);
  const name = RENAMED[id] ?? id;
  const shipped = () => hostedServerEntry(root, name);
  if (fromBase) return shipped();
  const servers = readJson(nodePath.join(root, ".mcp.json")).mcpServers;
  return servers?.[name] ?? servers?.[id] ?? shipped();
}

/** HTTP mode: probe hosted server `id` against its service's contract (mcp-contracts/). */
export async function probeHosted(
  root,
  id,
  { entry, fromBase, osEnv = process.env, fetchFn } = {},
) {
  const no = (reason) => ({ status: "unverifiable", ok: false, checks: {}, reason });
  let e;
  try {
    e = hostedEntry(root, id, { entry, fromBase });
  } catch (err) {
    return no(`no readable entry for ${id}: ${err.message}`);
  }
  if (!e?.url) return no(`no HTTP entry for ${id}${fromBase ? " in hosted-upstreams.json" : ""}`);
  const contractPath = nodePath.join(
    nodePath.dirname(HERE),
    "..",
    "mcp-contracts",
    `${contractServiceFor(id)}.tools.json`,
  );
  let contract;
  try {
    contract = readJson(contractPath);
  } catch {
    return no(`no contract for ${id} (${contractPath})`);
  }
  const tokenVar = helperTokenVar(e);
  // The helper serves the PD key only for the URL it is told (fail closed), as Claude Code tells it.
  const helperEnv = { ...osEnv, CLAUDE_CODE_MCP_SERVER_URL: e.url };
  const headers = tokenVar ? buildHeaders(tokenVar, { root, osEnv: helperEnv }).headers : {};
  if (tokenVar && !headers.Authorization) return no(`no key: ${tokenVar} not found in any source`);
  return probeHttp({
    url: e.url,
    headers,
    contractTools: contract.tools ?? [],
    ...(fetchFn ? { fetchFn } : {}),
  });
}

async function cli(argv) {
  const VALUED = ["--root", "--tree", "--entry"];
  const val = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);
  const id = argv.find((a, i) => !a.startsWith("--") && !VALUED.includes(argv[i - 1]));
  const root = nodePath.resolve(val("--root") ?? process.cwd());
  const fromBase = argv.includes("--from-base");
  const http = fromBase || argv.includes("--entry") || (id && !toolById(id));
  const v = http
    ? await probeHosted(root, id, { entry: val("--entry"), fromBase })
    : await probeTool(root, id, val("--tree") ? { tree: nodePath.resolve(val("--tree")) } : {});
  if (argv.includes("--json")) console.log(JSON.stringify(v));
  else {
    console.log(`[probe] ${id} ${v.version ?? ""}: ${v.status}${v.reason ? ` — ${v.reason}` : ""}`);
    for (const c of CHECKS)
      if (v.checks?.[c])
        console.log(
          `  ${c}: ${v.checks[c].ok ? "ok" : "FAIL"}${v.checks[c].detail ? ` (${v.checks[c].detail})` : ""}`,
        );
  }
  return EXIT[v.status] ?? 1;
}

if (isEntrypoint(import.meta.url)) cli(process.argv.slice(2)).then((c) => process.exit(c));
