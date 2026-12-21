// mcp-wrap/gate.mjs — version + capability gate (Codex promote-review findings #4 + #5).
//
// WHY: client.mjs mirrors the unity-mcp-cli HTTP contract the gate checks, by hand. That is
// upgrade-safer than importing CLI internals, but still version-sensitive. This module records
// the installed `unity-mcp-cli --version` and runs ONE cheap direct-vs-CLI contract smoke (a system
// `ping`) the first time it is used. If the direct contract does not match the CLI (different
// shape / unexpected error), it returns `forceCli:true` so the caller routes the whole session
// down the proven CLI-spawn path. The verdict is cached to a TTL file so it is NOT re-paid on
// every short-lived `cli.mjs` invocation — only once per TTL window per CLI version.
//
// It also runs a bounded REFLECTION smoke (the reflection find tool over the allow-listed
// McpBatch method) so setup can see whether the zero-Roslyn batch path is live. This is purely
// informational: batch.mjs auto-degrades to `script-execute` when reflection is unavailable, so
// a false here only means "the batch will run the slower-but-correct fallback".
//
// TOGGLES:
//   - MCPWRAP_FORCE_CLI=1 — gate short-circuits to forceCli (kill switch, no smoke spawned).
//   - MCPWRAP_NO_GATE=1   — skip the gate entirely (assume direct healthy; for benchmarking).
//   - MCPWRAP_BENCH=1     — one stderr line describing the verdict.

import { callDirect, callCli, call, cliIdentity, cliVersion, resolveCli, resolveConnection } from './client.mjs';
import { BATCH_METHOD } from './batch.mjs';
import { REFLECTION_TOOLS } from './tool-names.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const TMP = join(HERE, '.tmp');
const CACHE = join(TMP, 'gate-cache.json');
export const TTL_MS = 30 * 60 * 1000; // re-validate the contract at most every 30 min per CLI version.

export const BENCH = process.env.MCPWRAP_BENCH === '1';
export const FORCE_CLI = process.env.MCPWRAP_FORCE_CLI === '1';
const NO_GATE = process.env.MCPWRAP_NO_GATE === '1';

let _memo = null; // in-process memo (one short-lived cli.mjs process computes at most once).

export function resetGate() { _memo = null; }

// Pure staleness predicate — a cache entry is usable when it has a numeric `ts` within TTL_MS of
// `now` and (when a current key is given) its key matches. The key is the CLI's installation
// identity (cliIdentity); an older cache that only recorded `version` is compared by that. Extracted so gate-cache
// staleness is unit-testable without touching the filesystem or the system clock.
export function isCacheFresh(cache, currentKey, now = Date.now(), ttlMs = TTL_MS) {
  return !!(cache && typeof cache.ts === 'number' && now - cache.ts < ttlMs &&
    (currentKey == null || (cache.key ?? cache.version) === currentKey));
}

function loadCache(currentVersion) {
  try {
    const c = JSON.parse(readFileSync(CACHE, 'utf8'));
    if (isCacheFresh(c, currentVersion)) return c;
  } catch { /* no/old/corrupt cache → recompute */ }
  return null;
}
function saveCache(g) {
  try { mkdirSync(TMP, { recursive: true }); writeFileSync(CACHE, JSON.stringify(g)); } catch { /* best-effort */ }
}

// Bounded reflection availability probe: does the reflection find tool resolve the allow-listed
// McpBatch method? True => the zero-Roslyn batch path is live; false => batch.mjs degrades.
// The tool names the relay lists (GET /api/tools), or null when it lists nothing readable.
export async function listedTools(opts = {}, fetchFn = globalThis.fetch) {
  try {
    const { url, token } = resolveConnection(opts);
    const res = await fetchFn(`${url}/api/tools`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const list = Array.isArray(j) ? j : j?.tools;
    if (!Array.isArray(list)) return null;
    return new Set(list.map((t) => (typeof t === 'string' ? t : t?.name)).filter(Boolean));
  } catch { return null; }
}

export async function reflectionSmoke(opts = {}, fetchFn = globalThis.fetch) {
  // Plugin 1.x dropped the reflection tools; calling an unknown tool logs a console ERROR in the
  // editor, which then fails unity-validate's "0 console errors". Probe only a listed tool.
  const listed = await listedTools(opts, fetchFn);
  if (listed && !listed.has(REFLECTION_TOOLS.find)) return false;
  const m = BATCH_METHOD;
  const args = {
    filter: { Namespace: m.namespace, TypeName: m.typeName, MethodName: m.methodName },
    knownNamespace: true,
    typeNameMatchLevel: 5,
    methodNameMatchLevel: 5,
    parametersMatchLevel: 0,
  };
  const r = await call(REFLECTION_TOOLS.find, args, { ...opts, timeoutMs: opts.timeoutMs || 8000 });
  if (r.kind !== 'success') return false;
  const txt = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
  return /RunBatchFile/.test(txt); // method present in the resolved schema set
}

// Returns (and caches) the gate verdict:
//   { version, mode:'direct'|'cli', forceCli, directOk, contractOk, reflectionAvailable, reason, ts, cached }
export async function capabilityGate(opts = {}) {
  if (_memo) return _memo;

  if (FORCE_CLI) {
    _memo = { version: null, mode: 'cli', forceCli: true, directOk: false, contractOk: false, reflectionAvailable: false, reason: 'force-cli-env', ts: Date.now() };
    if (BENCH) process.stderr.write('[MCPWRAP_BENCH] gate forceCli (MCPWRAP_FORCE_CLI)\n');
    return _memo;
  }
  if (NO_GATE) {
    _memo = { version: null, mode: 'direct', forceCli: false, directOk: true, contractOk: true, reflectionAvailable: true, reason: 'gate-skipped', ts: Date.now() };
    return _memo;
  }

  const cli = resolveCli();
  const version = cliVersion(cli);
  const key = cliIdentity(cli, version);
  const cached = loadCache(key);
  if (cached) { _memo = { ...cached, cached: true }; return _memo; }

  let directOk = false, contractOk = false, reflectionAvailable = false, reason = null;
  try {
    const d = await callDirect('ping', { message: 'mcpwrap-gate' }, { ...opts, system: true, timeoutMs: opts.timeoutMs || 4000 });
    directOk = d.kind === 'success';
    if (!directOk) {
      reason = `direct-${d.reason}`;
    } else {
      const c = callCli('ping', { message: 'mcpwrap-gate' }, { ...opts, system: true, timeoutMs: 9000 });
      contractOk = c.kind === 'success' && JSON.stringify(c.data) === JSON.stringify(d.data);
      if (!contractOk) reason = c.kind === 'success' ? 'contract-mismatch' : `cli-${c.reason}`;
    }
  } catch (e) {
    reason = `gate-exception:${e && e.message}`;
  }

  if (directOk) {
    try { reflectionAvailable = await reflectionSmoke(opts); }
    catch { reflectionAvailable = false; }
  }

  const forceCli = !(directOk && contractOk);
  _memo = { version, key, cliSource: cli.source, mode: forceCli ? 'cli' : 'direct', forceCli, directOk, contractOk, reflectionAvailable, reason, ts: Date.now() };
  saveCache(_memo);
  if (BENCH) process.stderr.write(`[MCPWRAP_BENCH] gate version=${version} mode=${_memo.mode} directOk=${directOk} contractOk=${contractOk} reflection=${reflectionAvailable} reason=${reason}\n`);
  return _memo;
}
