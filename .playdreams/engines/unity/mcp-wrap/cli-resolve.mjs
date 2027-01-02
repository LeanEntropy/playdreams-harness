// mcp-wrap/cli-resolve.mjs — how mcp-wrap finds and runs unity-mcp-cli. It is PROJECT-LOCAL
// (.playdreams/mcp-external), resolved by the one local-package resolver (lib/local-pkg.mjs) and run
// as `process.execPath <entry>`. PATH is the explicit, labelled fallback in spawnCli — the ONE
// place a bare `unity-mcp-cli` is spawned (cli-resolver.test.mjs greps for any other).
import { spawnSync as spawnSyncNode, spawnSyncCmd } from '../../../scripts/lib/env-child.mjs';
import { identityKey, resolveInstalled } from '../../../scripts/lib/local-pkg.mjs';
import { existsSync } from 'node:fs';
import { dirname, resolve as pathResolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// unity-mcp-cli reads the project-scoped editor relay token; every other secret is scrubbed.
const UNITY_KEEP = ['UNITY_MCP_*'];
const CLI_PKG = 'unity-mcp-cli';
const PATH_FALLBACK = 'unity-mcp-cli';
const HARNESS_ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

// ---- resolving + spawning the CLI ------------------------------------------
// The EXISTING install lib/local-pkg.mjs resolveInstalled finds, every hop contained:
// { source: 'mcp-external' | 'legacy' | 'global', entry, version, identity }
// (entry = the validated realpath), { source: 'path-fallback' } (an opaque PATH command, or nothing
// at all), or { source: 'rejected', reason } — an install that failed a containment hop. A rejected
// install is NEVER retried through its PATH shim: spawnCli refuses it without spawning anything.
const ENTRY_SOURCES = new Set(['mcp-external', 'legacy', 'global']);
export function resolveCli({ root = HARNESS_ROOT, env = process.env } = {}) {
  const { hit, rejected } = resolveInstalled(CLI_PKG, CLI_PKG, { root, env });
  if (hit?.entry && ENTRY_SOURCES.has(hit.from) && existsSync(hit.entry))
    return { source: hit.from, entry: hit.entry, version: hit.version, identity: identityKey(hit.identity) };
  if (!hit && rejected.length)
    return { source: 'rejected', entry: null, version: null, identity: null, reason: rejected.join('; ') };
  return { source: 'path-fallback', entry: null, version: null, identity: null };
}
let warnedFallback = false;
// Every CLI spawn in mcp-wrap goes through here. `opts.cli` injects a resolveCli() result (tests).
export function spawnCli(args, opts = {}) {
  const { cli, ...rest } = opts;
  const c = cli ?? resolveCli();
  if (ENTRY_SOURCES.has(c.source)) return spawnSyncNode(process.execPath, [c.entry, ...args], rest);
  if (c.source === 'rejected') {
    const error = Object.assign(new Error(`${CLI_PKG} refused: ${c.reason}`), { code: 'EREJECTED' });
    return { pid: 0, status: null, signal: null, stdout: '', stderr: '', output: [], error };
  }
  if (!warnedFallback) {
    warnedFallback = true;
    process.stderr.write('[mcp-wrap] unity-mcp-cli is not installed locally or globally — FALLBACK to the unity-mcp-cli on PATH. Fix: node .playdreams/scripts/tool-currency.mjs install\n');
  }
  return spawnSyncCmd(PATH_FALLBACK, args, rest);
}

// The resolver reads the version from the package itself (no spawn); only the PATH fallback asks.
export function cliVersion(cli = resolveCli()) {
  if (ENTRY_SOURCES.has(cli.source)) return cli.version;
  return (spawnCli(['--version'], { cli, encoding: 'utf8', keepEnv: UNITY_KEEP }).stdout || '').trim();
}
// The gate's cache key: the installation identity (entry realpath | version | lock integrity) for
// the resolved CLI; the PATH fallback has no identity, so its version stands in, labelled.
export function cliIdentity(cli = resolveCli(), version = cliVersion(cli)) {
  return ENTRY_SOURCES.has(cli.source) ? `${cli.source}:${cli.identity}` : `path:${version}`;
}
