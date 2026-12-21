// mcp-wrap/client.mjs — persistent direct-HTTP runner for the hot Unity-MCP `run-tool`
// path, with transparent CLI-spawn fallback. Phase 1 / Lever 2.
//
// WHY: every `unity-mcp-cli run-tool ...` spawn pays a full Node cold-start (new process,
// ESM graph, commander parse, a background npm update-check). For a screen build that fires
// dozens of fast read calls, that fixed per-call tax dominates. This module keeps ONE
// long-lived Node process with a keepAlive HTTP agent (one reused TCP socket to the local
// relay) and POSTs directly to the relay — the EXACT request the CLI's `runTool` library
// makes — skipping the spawn entirely. The CLI stays the fallback and owns bootstrap/status/
// wait-for-ready.
//
// CONTRACT MIRROR — mirrors the unity-mcp-cli HTTP contract the gate checks:
//   - dist/lib/run-tool.js  `invokeTool()`  : POST `{url}/api/tools/{encodeURIComponent(name)}`
//       (system tools → `/api/system-tools/{name}`); headers `Content-Type: application/json`
//       + `Authorization: Bearer <token>` when a token is present; body = the args object
//       JSON-stringified (undefined/null → `{}`); response text → JSON-or-text; on !ok →
//       `{kind:'failure', reason:'http-error', httpStatus, data, message}`; fetch errors
//       classified timeout | connection-refused | connection-reset | network-error | unknown;
//       returns `{kind:'success', success:true, endpoint, httpStatus, data}`. Default timeout
//       60000 ms. NEVER throws past the boundary.
//   - dist/utils/config.js  `readConfig` / `resolveConnectionFromConfig` / `isCloudMode`,
//     dist/utils/port.js  `generatePortFromDirectory`, dist/lib/run-tool.js `resolveConnection`:
//       url/token precedence = explicit `--url/--token` override → project config
//       (Custom: `host`/`token`; Cloud: hardcoded cloud URL/`cloudToken`) → deterministic
//       localhost port (SHA256(dir.toLowerCase()) low-4-bytes-LE uint32 % 10000 + 20000).
//       `authOption` does NOT affect token resolution in the CLI (the server honours it
//       server-side); we mirror that — send the bearer whenever a token is configured.
//
// ADDITIVE / non-breaking: imports nothing from the CLI's internals (the small pure
// config/port functions are re-implemented here so an upstream module-layout change can't
// break us); the fallback only ever SHELLS OUT to the pinned `unity-mcp-cli` command surface;
// touches no upstream file, no connection mode, no `.env`, no play state.
//
// KILL SWITCH: `MCPWRAP_FORCE_CLI=1` (env) forces every call down the CLI-spawn path —
// instant rollback to the status quo with the module still imported.
// INSTRUMENTATION: `MCPWRAP_BENCH=1` (env) logs one `[MCPWRAP]` line per call to stderr
// (which path was taken + ms). OFF by default = zero overhead (no hrtime, no logging).

import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { cliIdentity, cliVersion, resolveCli, spawnCli } from './cli-resolve.mjs';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve as pathResolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Scratch stays inside the project: mcp-wrap/.tmp (gitignored), never OS temp.
const WRAP_TMP = join(dirname(fileURLToPath(import.meta.url)), '.tmp');

export { cliIdentity, cliVersion, resolveCli, spawnCli };

// unity-mcp-cli reads the project-scoped editor relay token; every other secret is scrubbed.
const UNITY_KEEP = ['UNITY_MCP_*'];

// ---- toggles (single source of truth, matches mcp-batch.mjs convention) -----
export const BENCH = process.env.MCPWRAP_BENCH === '1';
export const FORCE_CLI = process.env.MCPWRAP_FORCE_CLI === '1';

const DEFAULT_TIMEOUT_MS = 60000;            // mirrors run-tool.js DEFAULT_TIMEOUT_MS
const HEALTH_TIMEOUT_MS = 1500;              // cheap reachability probe budget
const CLOUD_SERVER_URL = 'https://ai-game.dev/mcp';   // mirrors config.js
const CONFIG_RELATIVE_PATH = 'UserSettings/AI-Game-Developer-Config.json';

// ---- default project path resolution (NO hardcoded project path) -----------
// Precedence: explicit opts.unityProjectPath (--path) > MCPWRAP_PROJECT_PATH env >
// the harness config.json `unityProjectDir` (legacy) / `gameDir` (general) (resolved
// relative to the harness/cwd root, same convention as emit-unity-ugui.mjs) > cwd itself.
// Pure + injectable (env/cwd/readFileFn) so it is unit-testable without a real filesystem walk.
export function resolveDefaultProjectPath({ env = process.env, cwd = process.cwd(), readFileFn = readFileSync } = {}) {
  if (env.MCPWRAP_PROJECT_PATH) return env.MCPWRAP_PROJECT_PATH;
  try {
    const cfg = JSON.parse(readFileFn(join(cwd, '.playdreams', 'config.json'), 'utf-8'));
    if (cfg && typeof cfg.unityProjectDir === 'string') return join(cwd, cfg.unityProjectDir);
    if (cfg && typeof cfg.gameDir === 'string') return join(cwd, cfg.gameDir);
  } catch { /* no/unreadable config.json -> fall through to cwd */ }
  return cwd;
}

// One keepAlive agent per scheme = one long-lived, reused TCP connection pool.
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 8, keepAliveMsecs: 30000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8, keepAliveMsecs: 30000 });

let directHealthy = null; // tri-state cache: null = unknown, true/false from last probe.

// ---- config / connection resolution (mirrors the CLI exactly) ---------------
export function generatePortFromDirectory(dir) {
  const hash = createHash('sha256').update(dir.toLowerCase()).digest();
  const int32 = hash.readInt32LE(0);
  const uint32 = int32 >>> 0;
  return 20000 + (uint32 % 10000);
}
function readConfig(projectPath) {
  try {
    return JSON.parse(readFileSync(join(projectPath, CONFIG_RELATIVE_PATH), 'utf-8'));
  } catch {
    return null; // missing/malformed → behave like the CLI's "no config" branch
  }
}
export function isCloudMode(config) {
  const m = config.connectionMode;
  return m === 'Cloud' || m === 1;
}
export function resolveConnectionFromConfig(config) {
  const cloud = isCloudMode(config);
  return { url: cloud ? CLOUD_SERVER_URL : config.host, token: cloud ? config.cloudToken : config.token };
}
// Same precedence as dist/lib/run-tool.js `resolveConnection`.
export function resolveConnection(opts = {}) {
  if (opts.url) {
    return { url: opts.url.replace(/\/$/, ''), token: opts.token };
  }
  const projectPath = pathResolve(opts.unityProjectPath || resolveDefaultProjectPath());
  const config = readConfig(projectPath);
  const fromConfig = config ? resolveConnectionFromConfig(config) : { url: undefined, token: undefined };
  const url = fromConfig.url
    ? fromConfig.url.replace(/\/$/, '')
    : `http://localhost:${generatePortFromDirectory(projectPath)}`;
  return { url, token: opts.token ?? fromConfig.token };
}

// ---- low-level keepAlive HTTP POST -----------------------------------------
function httpPost(endpoint, bodyJson, token, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(endpoint);
    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : http;
    const agent = isHttps ? httpsAgent : httpAgent;
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyJson) };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const req = lib.request(
      { protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST', agent, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, statusText: res.statusMessage || '', text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    const timer = setTimeout(() => { const e = new Error(`Tool call timed out after ${timeoutMs}ms.`); e.isTimeout = true; req.destroy(e); }, timeoutMs);
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    req.on('close', () => clearTimeout(timer));
    req.write(bodyJson);
    req.end();
  });
}

function parseJsonOrText(text) {
  if (!text || text.length === 0) return undefined;
  try { return JSON.parse(text); } catch { return text; }
}
export function serializeArgs(args) {
  if (args === undefined || args === null) return '{}';
  if (typeof args === 'string') { JSON.parse(args); return args; } // validate round-trip like the lib
  return JSON.stringify(args);
}
export function classifyError(err) {
  if (err && err.isTimeout) return 'timeout';
  const code = err && (err.code || (err.cause && err.cause.code));
  if (code === 'ECONNREFUSED') return 'connection-refused';
  if (code === 'ECONNRESET') return 'connection-reset';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'network-error';
  return 'unknown';
}

// ---- the direct path (no fallback) — returns the lib's `{kind}` union -------
export async function callDirect(tool, args, opts = {}) {
  const system = !!opts.system;
  const routePrefix = system ? '/api/system-tools' : '/api/tools';
  const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const { url, token } = resolveConnection(opts);
  const endpoint = `${url}${routePrefix}/${encodeURIComponent(tool)}`;
  let bodyJson;
  try { bodyJson = serializeArgs(args); }
  catch (e) { return { kind: 'failure', success: false, via: 'direct', endpoint, reason: 'invalid-input', message: String(e && e.message || e) }; }
  try {
    const res = await httpPost(endpoint, bodyJson, token, timeoutMs);
    const data = parseJsonOrText(res.text);
    if (res.status < 200 || res.status >= 300) {
      return { kind: 'failure', success: false, via: 'direct', endpoint, reason: 'http-error', httpStatus: res.status, data, message: res.statusText || `HTTP ${res.status}` };
    }
    // schema-mismatch guard: a 2xx with an empty body is not a valid tool response.
    if (data === undefined) {
      return { kind: 'failure', success: false, via: 'direct', endpoint, reason: 'schema-mismatch', httpStatus: res.status, message: 'empty response body on 2xx' };
    }
    return { kind: 'success', success: true, via: 'direct', endpoint, httpStatus: res.status, data };
  } catch (err) {
    return { kind: 'failure', success: false, via: 'direct', endpoint, reason: classifyError(err), message: String(err && err.message || err) };
  }
}


// ---- the CLI-spawn path (status quo) — used as fallback and kill switch -----
export function callCli(tool, args, opts = {}) {
  const system = !!opts.system;
  const sub = system ? 'run-system-tool' : 'run-tool';
  const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const cliArgs = [sub, tool];
  // Prefer the canonical project-config resolution (`--path`) so a transient/bad direct
  // override never poisons the fallback; only forward --url/--token when no path is known.
  const projectPath = opts.unityProjectPath || resolveDefaultProjectPath();
  if (projectPath) cliArgs.push('--path', projectPath);
  else { if (opts.url) cliArgs.push('--url', opts.url); if (opts.token) cliArgs.push('--token', opts.token); }
  mkdirSync(WRAP_TMP, { recursive: true });
  const dir = mkdtempSync(join(WRAP_TMP, 'mcpwrap-'));
  const inFile = join(dir, 'input.json');
  writeFileSync(inFile, serializeArgsSafe(args));
  cliArgs.push('--input-file', inFile, '--timeout', String(timeoutMs), '--raw');
  let r;
  try {
    r = spawnCli(cliArgs, { encoding: 'utf8', keepEnv: UNITY_KEEP, timeout: timeoutMs + 10000 });
  } finally {
    // Best-effort: the input file is spent once the CLI returns; a leftover dir is not worth a throw.
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
  const endpoint = `cli:${sub}/${tool}`;
  if (r.status === 0) {
    const data = parseJsonOrText((r.stdout || '').trim());
    return { kind: 'success', success: true, via: 'cli', endpoint, httpStatus: 200, data };
  }
  // CLI exited non-zero. For an http-error it prints the body to stdout; otherwise stderr.
  const stdoutData = parseJsonOrText((r.stdout || '').trim());
  return { kind: 'failure', success: false, via: 'cli', endpoint, reason: 'cli-error', data: stdoutData, message: (r.stderr || r.stdout || `exit ${r.status}`).trim().slice(-400) };
}
function serializeArgsSafe(args) {
  try { return serializeArgs(args); } catch { return '{}'; }
}

// ---- health gate ------------------------------------------------------------
// Cheap reachability probe (system-tool ping). Caches the verdict; when the direct path is
// known-unhealthy, `call()` routes everything to the CLI until `resetHealth()`.
export async function healthCheck(opts = {}) {
  const res = await callDirect('ping', {}, { ...opts, system: true, timeoutMs: opts.timeoutMs || HEALTH_TIMEOUT_MS });
  directHealthy = res.kind === 'success';
  return directHealthy;
}
export function resetHealth() { directHealthy = null; }
// The relay answered and the tool itself failed (it ran): never a transport problem.
export const isToolError = (r) => r?.reason === 'http-error' && r.httpStatus === 422;

// ---- the public hot-path entrypoint ----------------------------------------
// Direct HTTP first (when healthy + not force-CLI), transparent CLI fallback on any
// transport/HTTP failure. Tool-level errors are NOT a fallback trigger — they are returned as-is,
// exactly like the CLI would: HTTP 200 with an error payload, or HTTP 422 (plugin 1.x: "Tool
// execution failed"). The tool already RAN; re-running it via the CLI doubled every side effect
// and every console error (observed on plugin 1.7.1).
export async function call(tool, args, opts = {}) {
  const t0 = BENCH ? process.hrtime.bigint() : 0n;
  const log = (via, extra = '') => { if (BENCH) process.stderr.write(`[MCPWRAP] tool=${tool} path=${via} ms=${Math.round(Number(process.hrtime.bigint() - t0) / 1e6)}${extra}\n`); };

  if (FORCE_CLI || opts.forceCli) { const r = callCli(tool, args, opts); log('cli(forced)'); return r; }

  // Health gate: probe once; if the direct path is down, skip straight to CLI.
  if (directHealthy === null && !opts.noHealthGate) await healthCheck(opts);
  if (directHealthy === false) { const r = callCli(tool, args, opts); log('cli(unhealthy)'); return r; }

  const direct = await callDirect(tool, args, opts);
  if (direct.kind === 'success') { log('direct'); return direct; }

  // Any transport/HTTP failure (401/404/5xx http-error, connection-refused/-reset,
  // network-error, timeout, schema-mismatch, invalid-input) → transparent CLI fallback.
  if (opts.noFallback || isToolError(direct)) { log('direct(failed,no-fallback)', ` reason=${direct.reason}`); return direct; }
  directHealthy = null; // a failure may mean a reload/restart; re-probe next time.
  const r = callCli(tool, args, opts);
  log('cli(fallback)', ` directReason=${direct.reason}`);
  if (r.kind === 'success') r.fellBackFrom = direct.reason;
  return r;
}

// ---- delegated lifecycle (shell out to the CLI — do NOT reimplement) --------
export function waitForReady(opts = {}) {
  const P = opts.unityProjectPath || resolveDefaultProjectPath();
  const a = ['wait-for-ready', '--path', P, '--timeout', String(opts.timeoutMs || 120000)];
  if (opts.intervalMs) a.push('--interval', String(opts.intervalMs));
  const r = spawnCli(a, { encoding: 'utf8', keepEnv: UNITY_KEEP, timeout: (opts.timeoutMs || 120000) + 15000 });
  return { ok: r.status === 0 && /ready/i.test((r.stdout || '') + (r.stderr || '')), out: (r.stdout || '') + (r.stderr || '') };
}
export function status(opts = {}) {
  const P = opts.unityProjectPath || resolveDefaultProjectPath();
  const r = spawnCli(['status', '--path', P], { encoding: 'utf8', keepEnv: UNITY_KEEP });
  const out = (r.stdout || '') + (r.stderr || '');
  return { ok: /MCP server is reachable/i.test(out), reachable: /MCP server is reachable/i.test(out), out };
}

// Destroy the keepAlive sockets so a short-lived process can exit promptly.
export function closeAgents() { httpAgent.destroy(); httpsAgent.destroy(); }
