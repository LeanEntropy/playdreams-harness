#!/usr/bin/env node
// mcp-wrap/install.mjs — idempotent installer for the owned Unity-MCP Editor helpers
// (McpBatch.cs + McpAssetBatch.cs + the PlayDreams.MCP.Editor asmdef) into a TARGET Unity project.
// Promote Step 3 / B2 (Codex promote-review finding #7).
//
// USAGE
//   node install.mjs --target <unityProjectDir> [--dry-run]
//   node install.mjs --target <unityProjectDir> --uninstall [--dry-run]
//
// The templates ship in this package under templates/Editor/ and are deployed into a
// HARNESS-OWNED, stable path inside the target so we never collide with a project's own
// Assets/Scripts layout:
//     <target>/Assets/PlayDreams/MCP/Editor/{McpBatch.cs, McpAssetBatch.cs, PlayDreams.MCP.Editor.asmdef}
//
// IDEMPOTENCY / SAFETY (finding #7):
//   - Detects an EXISTING install (our manifest at the dest) OR ANY `PlayDreams.MCP.Editor`
//     asmdef already present anywhere under the target's Assets/ — and SKIPS with a clear
//     message rather than dropping a duplicate asmdef (which would break compilation).
//   - `--dry-run` reports the planned actions and mutates NOTHING.
//   - On a real install it writes a manifest, backs up any file it would overwrite, copies
//     the templates, then an asset refresh -> `wait-for-ready` -> the compile -> a batch smoke that the
//     batch method resolves. The refresh goes through the tool the plugin lists (tool-names.mjs);
//     when it lists none, the refresh is skipped with the reason (an unlisted tool logs a console
//     ERROR in the editor).
//   - `--uninstall` restores from the manifest/backup (removes copied files, restores backups).
//
// This installer NEVER runs a real install when --dry-run is set. The editor calls
// (refresh / wait-for-ready / batch smoke) are only issued on a real install.

import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve as pathResolve, relative } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = join(HERE, 'templates', 'Editor');
const TEMPLATE_FILES = ['McpBatch.cs', 'McpAssetBatch.cs', 'PlayDreams.MCP.Editor.asmdef'];
const ASMDEF_NAME = 'PlayDreams.MCP.Editor';
// Harness-owned dest path inside the target's Assets — stable, collision-resistant.
const DEST_REL = join('Assets', 'PlayDreams', 'MCP', 'Editor');
const MANIFEST_NAME = '.mcp-wrap-install.json';
const VERSION = '1.0.0';

// ---- tiny arg parser --------------------------------------------------------
function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--uninstall') flags.uninstall = true;
    else if (a === '--target') flags.target = argv[++i];
    else if (a.startsWith('--target=')) flags.target = a.slice('--target='.length);
  }
  return flags;
}

function log(...a) { process.stdout.write(a.join(' ') + '\n'); }
function fail(msg) { process.stderr.write(`[mcp-wrap install] ${msg}\n`); process.exitCode = 1; }

// Recursively find every *.asmdef under a directory whose declared name === ASMDEF_NAME,
// OR whose filename is `${ASMDEF_NAME}.asmdef`. Returns matching absolute paths.
function findExistingAsmdefs(rootDir) {
  const hits = [];
  if (!existsSync(rootDir)) return hits;
  const stack = [rootDir];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) { stack.push(full); continue; }
      if (!e.name.endsWith('.asmdef')) continue;
      if (e.name === `${ASMDEF_NAME}.asmdef`) { hits.push(full); continue; }
      try {
        const j = JSON.parse(readFileSync(full, 'utf8'));
        if (j && j.name === ASMDEF_NAME) hits.push(full);
      } catch { /* unparseable asmdef — ignore */ }
    }
  }
  return hits;
}

function readManifest(destAbs) {
  const p = join(destAbs, MANIFEST_NAME);
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

// Refresh through the tool the plugin lists; false (logged, nothing sent) when it lists none.
async function refreshAssets(call, opts, tn) {
  const { discoverTools, request, UnityCapabilityError } = tn ?? (await import('./tool-names.mjs'));
  let req;
  try { req = request('refresh', await discoverTools(opts)); }
  catch (e) {
    if (e instanceof UnityCapabilityError) { fail(`refresh skipped: ${e.message}`); return false; }
    throw e;
  }
  log(`  ... refresh (${req.tool})`);
  await call(req.tool, req.args, opts);
  return true;
}

// After the copy: refresh, wait for ready AND for the compile (waitIdle), then a one-op batch. The
// batch resolves McpBatch.RunBatchFile through whichever path the plugin offers (reflection before
// 1.0, the C# exec tool after); a reflection-only probe always failed on a 1.x+ plugin, and a smoke
// sent before the compile finished found no method (live plugin 2.0.1, 2026-12-02).
export async function postInstallSmoke(target, deps = {}) {
  const client = deps.client ?? (await import('./client.mjs'));
  const tn = deps.toolNames ?? (await import('./tool-names.mjs'));
  const runBatch = deps.batch ?? (await import('./batch.mjs')).batch;
  const opts = { unityProjectPath: target };
  if (!(await refreshAssets(client.call, opts, tn))) return { ok: false, reason: 'refresh skipped' };
  log('  ... wait-for-ready');
  const ready = await client.waitForReady(opts);
  if (!ready?.ok) return { ok: false, reason: 'editor did not become ready after refresh — verify the install in Unity manually.' };
  const idle = await tn.waitIdle(client.call, opts, await tn.discoverTools(opts));
  if (!idle.ok) return { ok: false, reason: idle.reason };
  log('  ... batch smoke (McpBatch.RunBatchFile, one scene-roots op)');
  const r = await runBatch(target, [{ op: 'scene-roots', id: 'smoke' }], opts);
  return r?.ok
    ? { ok: true, via: r.via }
    : { ok: false, reason: `batch smoke failed via ${r?.via}: ${r?.error ?? r?.degradeReason ?? 'no result'}` };
}

// ---- install ----------------------------------------------------------------
async function doInstall(flags) {
  const target = pathResolve(flags.target);
  if (!existsSync(target)) { fail(`target does not exist: ${target}`); return; }
  const assetsDir = join(target, 'Assets');
  if (!existsSync(assetsDir)) { fail(`target has no Assets/ folder — not a Unity project? ${assetsDir}`); return; }

  const destAbs = join(target, DEST_REL);
  const mode = flags.dryRun ? 'DRY-RUN' : 'INSTALL';
  log(`[mcp-wrap install] ${mode}`);
  log(`  target:    ${target}`);
  log(`  dest:      ${DEST_REL}`);
  log(`  templates: ${TEMPLATE_FILES.join(', ')}`);

  // --- conflict / existing-install detection (idempotent) -------------------
  const ourManifest = readManifest(destAbs);
  const existingAsmdefs = findExistingAsmdefs(assetsDir);
  if (ourManifest || existingAsmdefs.length > 0) {
    log('');
    log('[mcp-wrap install] SKIP — existing install / conflict detected (idempotent, no duplicate asmdef):');
    if (ourManifest) {
      log(`  - this package's manifest is already present at ${join(DEST_REL, MANIFEST_NAME)} (version ${ourManifest.version || '?'}).`);
    }
    for (const a of existingAsmdefs) {
      log(`  - found existing '${ASMDEF_NAME}' asmdef: ${relative(target, a)}`);
    }
    log(`  A second copy of '${ASMDEF_NAME}' would duplicate the asmdef + its classes and BREAK compilation.`);
    log('  No files written. To replace, run --uninstall first (or remove the existing asmdef), then install.');
    return;
  }

  // --- plan -----------------------------------------------------------------
  const plan = TEMPLATE_FILES.map((f) => {
    const src = join(TEMPLATE_DIR, f);
    const dst = join(destAbs, f);
    return { file: f, src, dst, overwrite: existsSync(dst) };
  });
  log('');
  log('[mcp-wrap install] planned actions:');
  log(`  + mkdir ${DEST_REL}`);
  for (const p of plan) log(`  + copy templates/Editor/${p.file} -> ${join(DEST_REL, p.file)}${p.overwrite ? ' (OVERWRITE: backup first)' : ''}`);
  log(`  + write manifest ${join(DEST_REL, MANIFEST_NAME)}`);
  log('  + editor: refresh -> wait-for-ready -> compile -> batch smoke (McpBatch.RunBatchFile)');

  if (flags.dryRun) { log(''); log('[mcp-wrap install] DRY-RUN — nothing was written.'); return; }

  // --- real install ---------------------------------------------------------
  for (const f of TEMPLATE_FILES) {
    if (!existsSync(join(TEMPLATE_DIR, f))) { fail(`template missing: ${f}`); return; }
  }
  mkdirSync(destAbs, { recursive: true });
  const backups = {};
  for (const p of plan) {
    if (p.overwrite) {
      const bak = `${p.dst}.mcpwrap-bak`;
      copyFileSync(p.dst, bak);
      backups[p.file] = bak;
    }
    copyFileSync(p.src, p.dst);
    log(`  [V] copied ${p.file}`);
  }
  const manifest = {
    harnessPackage: 'mcp-wrap', version: VERSION, installedAt: new Date().toISOString(),
    destRel: DEST_REL, files: TEMPLATE_FILES, backups,
  };
  writeFileSync(join(destAbs, MANIFEST_NAME), JSON.stringify(manifest, null, 2));
  log(`  [V] wrote manifest`);

  // --- editor smoke (refresh -> ready -> reflection-find) -------------------
  // Only reached on a real install (never in --dry-run). Imported lazily so dry-run/uninstall
  // never require the editor or the runtime modules' connection logic.
  try {
    const s = await postInstallSmoke(target);
    if (s.ok) log(`  [V] smoke PASSED — McpBatch.RunBatchFile resolves (via ${s.via}); batch path is live.`);
    else if (s.reason !== 'refresh skipped') fail(`smoke failed (files ARE installed): ${s.reason}`);
  } catch (e) {
    fail(`post-install smoke errored (files ARE installed): ${e && e.message || e}`);
  }
  log('[mcp-wrap install] done.');
}

// ---- uninstall --------------------------------------------------------------
async function doUninstall(flags) {
  const target = pathResolve(flags.target);
  const destAbs = join(target, DEST_REL);
  const manifest = readManifest(destAbs);
  const mode = flags.dryRun ? 'DRY-RUN' : 'UNINSTALL';
  log(`[mcp-wrap install] ${mode} (uninstall)`);
  log(`  target: ${target}`);
  if (!manifest) {
    log(`[mcp-wrap install] no manifest at ${join(DEST_REL, MANIFEST_NAME)} — nothing this installer placed here. Skipping (idempotent).`);
    return;
  }
  log('[mcp-wrap install] planned restore:');
  for (const f of (manifest.files || [])) {
    const bak = (manifest.backups || {})[f];
    if (bak) log(`  ~ restore ${join(DEST_REL, f)} from backup`);
    else log(`  - remove ${join(DEST_REL, f)}`);
  }
  log(`  - remove manifest ${join(DEST_REL, MANIFEST_NAME)}`);
  log('  + editor: refresh');

  if (flags.dryRun) { log(''); log('[mcp-wrap install] DRY-RUN — nothing was changed.'); return; }

  for (const f of (manifest.files || [])) {
    const dst = join(destAbs, f);
    const bak = (manifest.backups || {})[f];
    if (bak && existsSync(bak)) { copyFileSync(bak, dst); rmSync(bak); log(`  [V] restored ${f}`); }
    else if (existsSync(dst)) { rmSync(dst); log(`  [V] removed ${f}`); }
    // also drop the regenerated .meta for files we placed (only when no backup existed)
    if (!bak && existsSync(`${dst}.meta`)) { rmSync(`${dst}.meta`); }
  }
  rmSync(join(destAbs, MANIFEST_NAME), { force: true });
  try {
    const { call } = await import('./client.mjs');
    if (await refreshAssets(call, { unityProjectPath: target })) log('  [V] refresh issued');
  } catch (e) { log(`  (refresh skipped: ${e && e.message || e})`); }
  log('[mcp-wrap install] uninstall done.');
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (!flags.target) { fail('missing --target <unityProjectDir>'); return; }
  if (flags.uninstall) await doUninstall(flags);
  else await doInstall(flags);
}
if (process.argv[1] && import.meta.url === pathToFileURL(pathResolve(process.argv[1])).href) main();
