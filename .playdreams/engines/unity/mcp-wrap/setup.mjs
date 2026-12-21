#!/usr/bin/env node
// mcp-wrap/setup.mjs — reversible, idempotent Unity-MCP setup for the accelerated path.
// Promote Step 3 / B2 (Codex promote-review findings #8 reversible local-mode, #5 reflection).
//
// USAGE
//   node setup.mjs --path <unityProjectDir> [--dry-run]     # apply (or preview) setup
//   node setup.mjs --path <unityProjectDir> --restore       # roll back local-mode from backup
//
// STEPS (each idempotent — detects "already done" and no-ops):
//   (a) LOCAL-MODE flip — back up UserSettings/AI-Game-Developer-Config.json, then
//       `unity-mcp-cli bootstrap-local`, then verify the relay is reachable. Already on a
//       Custom/local connectionMode -> NO-OP. `--restore` rolls the config back from the backup.
//   (b) REFLECTION-ENABLE — `unity-mcp-cli configure --enable-tools <the two reflection tools>`.
//       Both already enabled in config -> NO-OP. A plugin whose exec tool is `csharp-exec` (1.x+,
//       picked by tool-names.mjs from the plugin's listing) has no reflection tools -> NO-OP.
//       (The wrapper's METHOD_ALLOW_LIST is the real safety boundary; this is for native-MCP
//       parity — see HANDOFF.)
//   (c) Print the relay <10s "split, don't retry" rule (50-op batch cap).
//
// SAFETY: `--dry-run` mutates NOTHING — it only reports what each step WOULD do. The config is
// only ever WRITTEN by `bootstrap-local` / `configure` (the pinned CLI), never hand-edited here,
// and a `.cloud-backup` is taken before the flip so `--restore` is a clean rollback.

import { readFileSync, copyFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { generatePortFromDirectory, spawnCli } from './client.mjs';
import { CAPABILITIES, discoverTools, pick, REFLECTION_TOOLS as REFLECTION } from './tool-names.mjs';
import { resolve as pathResolve, join } from 'node:path';

// unity-mcp-cli reads the project-scoped editor relay token; every other secret is scrubbed.
const UNITY_KEEP = ['UNITY_MCP_*'];

const CONFIG_REL = join('UserSettings', 'AI-Game-Developer-Config.json');
const BACKUP_SUFFIX = '.cloud-backup';
const REFLECTION_TOOLS = [REFLECTION.call, REFLECTION.find];

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--restore') flags.restore = true;
    else if (a === '--path') flags.path = argv[++i];
    else if (a.startsWith('--path=')) flags.path = a.slice('--path='.length);
  }
  return flags;
}

function log(...a) { process.stdout.write(a.join(' ') + '\n'); }
function fail(msg) { process.stderr.write(`[mcp-wrap setup] ${msg}\n`); process.exitCode = 1; }

function readConfig(configPath) {
  try { return JSON.parse(readFileSync(configPath, 'utf8')); } catch { return null; }
}
function isLocalMode(config) {
  // CLI semantics: connectionMode 'Cloud'/1 => cloud; anything else ('Custom'/'Local'/0) => local.
  const m = config && config.connectionMode;
  return !(m === 'Cloud' || m === 1);
}
function reflectionEnabled(config) {
  const tools = (config && (config.tools || config.Tools)) || [];
  if (!Array.isArray(tools)) return false;
  return REFLECTION_TOOLS.every((name) =>
    tools.some((t) => (t.name || t.Name) === name && (t.enabled === true || t.Enabled === true)));
}

// ---- step (a): local-mode flip ---------------------------------------------
function stepLocalMode(target, configPath, flags) {
  log('--- (a) LOCAL-MODE flip ---');
  const config = readConfig(configPath);
  if (!config) {
    log(`  config not found at ${CONFIG_REL} — the editor writes it on first connect.`);
    if (flags.dryRun) { log('  WOULD: bootstrap-local once the config exists, then verify reachability.'); return; }
    log('  Running bootstrap-local to create a local config...');
    runBootstrapLocal(target, null);
    return;
  }
  if (isLocalMode(config)) {
    log(`  [V] NO-OP — already LOCAL (connectionMode='${config.connectionMode}'). No backup, no flip.`);
    return;
  }
  // Currently cloud -> needs the flip.
  const backupPath = configPath + BACKUP_SUFFIX;
  if (flags.dryRun) {
    log(`  WOULD: back up config -> ${CONFIG_REL}${BACKUP_SUFFIX}`);
    log(`  WOULD: unity-mcp-cli bootstrap-local --path <target> --url ${bootstrapArgs(target, config)[4]} --token <the plugin's token>`);
    log('  WOULD: verify relay reachable (status); restore from backup on failure.');
    return;
  }
  log(`  backing up config -> ${CONFIG_REL}${BACKUP_SUFFIX}`);
  copyFileSync(configPath, backupPath);
  runBootstrapLocal(target, config);
}

// bootstrap-local REQUIRES --url and --token (unity-mcp-cli 0.91 and 1.x alike). Keep the plugin's own
// host + token when it has them, so only connectionMode changes; else the CLI's deterministic port.
export function bootstrapArgs(target, config) {
  const url = config?.host || `http://localhost:${generatePortFromDirectory(target)}`;
  const token = config?.token || randomBytes(24).toString('base64url');
  return ['bootstrap-local', '--path', target, '--url', url, '--token', token];
}

function runBootstrapLocal(target, config) {
  const r = spawnCli(bootstrapArgs(target, config), { encoding: 'utf8', keepEnv: UNITY_KEEP });
  process.stdout.write((r.stdout || '').trim() + '\n');
  if (r.status !== 0) { fail(`bootstrap-local failed: ${(r.stderr || '').trim().slice(-300)}`); return; }
  const s = spawnCli(['status', '--path', target], { encoding: 'utf8', keepEnv: UNITY_KEEP });
  const reachable = /MCP server is reachable/i.test((s.stdout || '') + (s.stderr || ''));
  log(reachable ? '  [V] relay reachable after flip.' : '  [X] relay NOT reachable — an editor restart may be needed (config is written; --restore rolls back).');
}

function stepRestore(_target, configPath, flags) {
  log('--- (a) LOCAL-MODE restore ---');
  const backupPath = configPath + BACKUP_SUFFIX;
  if (!existsSync(backupPath)) {
    log(`  no backup at ${CONFIG_REL}${BACKUP_SUFFIX} — nothing to restore (idempotent).`);
    return;
  }
  if (flags.dryRun) { log(`  WOULD: restore ${CONFIG_REL} from ${CONFIG_REL}${BACKUP_SUFFIX}.`); return; }
  copyFileSync(backupPath, configPath);
  log(`  [V] restored ${CONFIG_REL} from backup. Restart the editor for it to take effect.`);
}

// True when the plugin's listing proves a 1.x+ plugin (exec tool `csharp-exec`): no reflection tools.
// An unreadable listing is not proof either way (pick throws) -> false, keep the old behaviour.
export async function isModernPlugin(target, discover = discoverTools) {
  try {
    return pick(await discover({ unityProjectPath: target }), CAPABILITIES.exec.candidates) === 'csharp-exec';
  } catch { return false; }
}

// ---- step (b): reflection-enable -------------------------------------------
async function stepReflection(target, configPath, flags) {
  log('--- (b) REFLECTION-ENABLE ---');
  if (await isModernPlugin(target)) {
    log('  [V] NO-OP — the plugin lists csharp-exec (1.x+): it has no reflection tools; batches use csharp-exec.');
    return;
  }
  const config = readConfig(configPath);
  if (config && reflectionEnabled(config)) {
    log(`  [V] NO-OP — ${REFLECTION_TOOLS.join(' + ')} already enabled in config.`);
    return;
  }
  if (flags.dryRun) {
    const state = config ? 'one or both DISABLED' : 'config absent';
    log(`  ${state} -> WOULD: unity-mcp-cli configure --path <target> --enable-tools ${REFLECTION_TOOLS.join(',')}`);
    return;
  }
  log(`  enabling ${REFLECTION_TOOLS.join(', ')} ...`);
  const r = spawnCli(['configure', '--path', target, '--enable-tools', REFLECTION_TOOLS.join(',')], { encoding: 'utf8', keepEnv: UNITY_KEEP });
  if (r.status !== 0) { fail(`configure failed: ${(r.stderr || '').trim().slice(-300)}`); return; }
  log('  [V] reflection tools enabled (config-only, additive).');
}

// ---- step (c): relay rule ---------------------------------------------------
function stepRelayRule() {
  log('--- (c) RELAY <10s RULE ---');
  log('  Keep every editor-side call under ~10s or the relay re-delivers it (up to 10x — the classic hang).');
  log('  The batch wrapper caps a batch at 50 ops and REFUSES oversized batches with "split, don\'t retry".');
  log('  After any refresh (cli.mjs refresh) / play-mode change (cli.mjs play-state): wait-for-ready before the next call.');
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (!flags.path) { fail('missing --path <unityProjectDir>'); return; }
  const target = pathResolve(flags.path);
  const configPath = join(target, CONFIG_REL);
  const mode = flags.restore ? 'RESTORE' : (flags.dryRun ? 'DRY-RUN' : 'APPLY');
  log(`[mcp-wrap setup] ${mode}`);
  log(`  target: ${target}`);
  log(`  config: ${CONFIG_REL}`);
  log('');

  if (flags.restore) { stepRestore(target, configPath, flags); return; }
  stepLocalMode(target, configPath, flags);
  log('');
  await stepReflection(target, configPath, flags);
  log('');
  stepRelayRule();
  if (flags.dryRun) { log(''); log('[mcp-wrap setup] DRY-RUN — nothing was changed.'); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === pathResolve(process.argv[1])) main();
