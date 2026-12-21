#!/usr/bin/env node
// mcp-wrap/cli.mjs — the drop-in entrypoint for the accelerated Unity-MCP path (Plan A1).
//
// A near drop-in for `unity-mcp-cli` so skills can switch with a minimal command change:
//     node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool <name> [--input <json> | --input-file <f>] [--raw] ...
//
// COMMANDS
//   run-tool <name>          → client.call(name, args)              (direct-HTTP, CLI fallback)
//   run-system-tool <name>   → client.call(name, args, {system})   (/api/system-tools/*)
//   batch <ops.json>         → batch.mjs (reflection batch; script-execute degrade; relay-10s cap)
//   wait-for-ready           → delegates to the pinned unity-mcp-cli
//   status                   → delegates to the pinned unity-mcp-cli
//   console-errors           → console.mjs: Unity's own Console counts + error lines (exit 1 on errors)
//   refresh                  → refresh assets (recompile) through the tool the plugin lists
//   play-state get|enter|exit → read / enter / exit play mode through the tool the plugin lists
//   version                 → mcp-wrap version + pinned unity-mcp-cli --version + gate verdict
//
// `refresh` and `play-state` pick their tool from the plugin's own listing (tool-names.mjs), so they
// work on every plugin generation; when the plugin lists none they refuse and send nothing.
//
// FLAGS  --input <json>  --input-file <file>  --path <p>  --url <u>  --token <t>
//        --timeout <ms>  --raw
//
// TOGGLES (honored via the imported modules): MCPWRAP_FORCE_CLI, MCPWRAP_NO_REFLECTION,
//   MCPWRAP_BENCH, MCPWRAP_NO_GATE. The version/capability gate (gate.mjs) runs once per process
//   (TTL-file-cached across processes); on a contract mismatch it routes the call down the CLI.
//
// OUTPUT  `--raw` prints the tool's raw response data as JSON (matches `unity-mcp-cli … --raw`,
//   so it is a semantic drop-in). Without `--raw`, prints the full wrapper envelope as pretty
//   JSON ({ via, kind, httpStatus, data, … }). Exit 0 on success, 1 on failure.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { call, waitForReady, status, cliVersion, closeAgents } from './client.mjs';
import { batch as runBatch } from './batch.mjs';
import { capabilityGate } from './gate.mjs';
import { consoleCounts } from './console.mjs';
import { discoverTools, parsePlayState, request, UnityCapabilityError, waitIdle } from './tool-names.mjs';

const MCPWRAP_VERSION = '1.0.0';

// ---- tiny arg parser --------------------------------------------------------
// Positionals: [command, name]. Value flags consume the next token; --raw is boolean.
const VALUE_FLAGS = new Set(['--input', '--input-file', '--path', '--url', '--token', '--timeout']);
export function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--raw') { flags.raw = true; continue; }
    if (VALUE_FLAGS.has(a)) { flags[a.slice(2)] = argv[++i]; continue; }
    if (a.startsWith('--') && a.includes('=')) { const [k, v] = a.slice(2).split(/=(.*)/s); flags[k] = v; continue; }
    positionals.push(a);
  }
  return { command: positionals[0], name: positionals[1], flags };
}

// Resolve the tool args object from --input (JSON string) or --input-file (path), else {}.
function resolveInput(flags) {
  if (flags.input != null) return JSON.parse(flags.input);
  if (flags['input-file'] != null) return JSON.parse(readFileSync(flags['input-file'], 'utf8'));
  return {};
}

export function buildOpts(flags) {
  const opts = {};
  if (flags.path) opts.unityProjectPath = flags.path;
  if (flags.url) opts.url = flags.url;
  if (flags.token) opts.token = flags.token;
  if (flags.timeout) opts.timeoutMs = Number(flags.timeout);
  return opts;
}

function emit(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
function emitPretty(obj) { process.stdout.write(JSON.stringify(obj, null, 2) + '\n'); }
function fail(msg) { process.stderr.write(`[mcp-wrap] ${msg}\n`); process.exitCode = 1; }

async function runToolCommand({ name, flags }, system) {
  if (!name) { fail(`${system ? 'run-system-tool' : 'run-tool'} requires a <name>`); return; }
  let args;
  try { args = resolveInput(flags); }
  catch (e) { fail(`bad --input/--input-file: ${e.message}`); return; }
  const opts = buildOpts(flags);
  // Version/capability gate: forces the CLI transport for the session on a contract mismatch.
  const gate = await capabilityGate(opts);
  const r = await call(name, args, { ...opts, system, forceCli: gate.forceCli || opts.forceCli });
  if (flags.raw) {
    // Drop-in with `unity-mcp-cli … --raw`: emit only the tool's raw response data.
    if (r.data !== undefined) process.stdout.write(JSON.stringify(r.data) + '\n');
    else emit({ error: r.reason || 'no-data', message: r.message });
  } else {
    emitPretty({ via: r.via, kind: r.kind, httpStatus: r.httpStatus, fellBackFrom: r.fellBackFrom, data: r.data, reason: r.reason, message: r.message });
  }
  if (r.kind !== 'success') process.exitCode = 1;
}

async function batchCommand({ name, flags }) {
  const opsFile = name || flags['input-file'];
  if (!opsFile) { fail('batch requires an <ops.json> file (or --input-file)'); return; }
  let parsed;
  try { parsed = JSON.parse(readFileSync(opsFile, 'utf8')); }
  catch (e) { fail(`bad ops file: ${e.message}`); return; }
  const ops = Array.isArray(parsed) ? parsed : parsed.ops;
  if (!Array.isArray(ops)) { fail('ops file must be a JSON array of ops, or { "ops": [...] }'); return; }
  const opts = buildOpts(flags);
  const P = opts.unityProjectPath;
  const passthrough = Array.isArray(parsed) ? {} : { continueOnError: !!parsed.continueOnError, dryRun: !!parsed.dryRun, maxOps: parsed.maxOps };
  let r;
  try { r = await runBatch(P, ops, { ...passthrough, ...opts }); }
  catch (e) {
    if (e instanceof UnityCapabilityError) { fail(e.message); return; }
    throw e;
  }
  if (flags.raw) emit(r.result ?? { error: r.error || 'no-result', message: r.message });
  else emitPretty(r);
  if (!r.ok) process.exitCode = 1;
}

// Run a named capability through the tool the plugin lists. Refused (nothing sent) => null.
async function runCapability(capability, input, flags) {
  const opts = buildOpts(flags);
  const gate = await capabilityGate(opts);
  const callOpts = { ...opts, forceCli: gate.forceCli || opts.forceCli };
  let req;
  try { req = request(capability, await discoverTools(callOpts), input); }
  catch (e) {
    if (e instanceof UnityCapabilityError) { fail(e.message); return null; }
    throw e;
  }
  const r = await call(req.tool, req.args, callOpts);
  if (r.kind !== 'success') fail(`${req.tool}: ${r.reason || 'failed'}${r.message ? ` — ${r.message}` : ''}`);
  return { tool: req.tool, r };
}

const PLAY_STATE_ACTIONS = { enter: true, exit: false };

async function playStateCommand({ name, flags }) {
  if (name === 'get') {
    const out = await runCapability('playStateGet', {}, flags);
    if (!out || out.r.kind !== 'success') return;
    const state = parsePlayState(out.r.data);
    emitPretty({ tool: out.tool, ...(state ?? { error: 'play state unreadable', data: out.r.data }) });
    if (!state) process.exitCode = 1;
    return;
  }
  if (!(name in PLAY_STATE_ACTIONS)) { fail('play-state requires get | enter | exit'); return; }
  const out = await runCapability('playStateSet', { playing: PLAY_STATE_ACTIONS[name] }, flags);
  if (out) emitPretty({ tool: out.tool, kind: out.r.kind, data: out.r.data });
}

async function main() {
  const { command, name, flags } = parseArgs(process.argv.slice(2));
  try {
    switch (command) {
      case 'run-tool':        await runToolCommand({ name, flags }, false); break;
      case 'run-system-tool': await runToolCommand({ name, flags }, true);  break;
      case 'batch':           await batchCommand({ name, flags }); break;
      case 'wait-for-ready': {
        const opts = buildOpts(flags);
        const r = waitForReady(opts);
        process.stdout.write(r.out.trim() + '\n');
        if (!r.ok) process.exitCode = 1;
        break;
      }
      case 'status': {
        const r = status(buildOpts(flags));
        process.stdout.write(r.out.trim() + '\n');
        if (!r.reachable) process.exitCode = 1;
        break;
      }
      case 'console-errors': {
        // unity-validate's authority: Unity's own Console counts (exit 1 on any error).
        const opts = buildOpts(flags);
        const gate = await capabilityGate(opts);
        const r = await consoleCounts(call, { ...opts, forceCli: gate.forceCli });
        emitPretty(r);
        if (!r.ok) process.exitCode = 1;
        break;
      }
      case 'refresh': {
        const out = await runCapability('refresh', {}, flags);
        if (!out) break;
        // Return only once the compile the refresh started has finished (waitIdle).
        const opts = buildOpts(flags);
        const idle = out.r.kind === 'success' ? await waitIdle(call, opts, await discoverTools(opts)) : { ok: true };
        emitPretty({ tool: out.tool, kind: out.r.kind, data: out.r.data, ...(idle.ok ? {} : { error: idle.reason }) });
        if (!idle.ok) process.exitCode = 1;
        break;
      }
      case 'play-state': await playStateCommand({ name, flags }); break;
      case 'version': {
        const gate = await capabilityGate(buildOpts(flags));
        emitPretty({ mcpWrap: MCPWRAP_VERSION, unityMcpCli: cliVersion(), gate });
        break;
      }
      default:
        fail(`unknown command '${command || ''}'. Use: run-tool | run-system-tool | batch | wait-for-ready | status | console-errors | refresh | play-state | version`);
    }
  } catch (e) {
    fail(`unhandled: ${e && e.stack || e}`);
  } finally {
    closeAgents();
  }
}
// Only auto-run when executed directly (`node cli.mjs ...`) — importing this module (e.g. from
// a colocated unit test, to reuse the pure `parseArgs`/`buildOpts` helpers) must not trigger a
// live run.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
