// mcp-wrap/batch.mjs — Phase 1 / Lever 3: route the owned McpBatch editor method through the
// persistent direct-HTTP client via the reflection call tool (ZERO Roslyn), with a method
// ALLOW-LIST and a C# exec capability-degrade fallback (`csharp-exec`, or `script-execute` on
// older plugins — tool-names.mjs picks the one the installed plugin lists).
//
// WHY: Lever 1 collapsed N reads into ONE round-trip but still paid the ~1.7s Roslyn compile
// of `script-execute` (it compiles a 1-line C# body referencing all loaded assemblies, every
// call). Our batch logic already lives precompiled in the owned editor asmdef
// `PlayDreams.MCP.Editor.McpBatch.RunBatchFile`. The reflection call tool invokes that method
// directly — no compile — and Lever 2's keepAlive direct-HTTP client removes the node
// cold-start. Same FILE-IN / FILE-OUT contract as the script-execute path, so the editor side
// (McpBatch.cs) is untouched.
//
// SAFETY (per Codex finding #4): the method ALLOW-LIST is the security boundary — only vetted,
// side-effect-bounded methods may be invoked by reflection through this wrapper. Reflection can
// call ANY method (incl. private); we refuse anything not explicitly allow-listed.
//
// TOGGLES / ROLLBACK:
//   - `MCPWRAP_FORCE_CLI=1`  — honored via client.call(): forces the CLI-spawn transport for
//     BOTH the reflection and script-execute calls (status-quo transport, module still imported).
//   - `MCPWRAP_NO_REFLECTION=1` — Lever-3 capability-degrade kill switch: skip reflection
//     entirely and use the proven script-execute path (the Lever-1 mechanism). Reverts Lever 3
//     while keeping Lever 1+2.
//   - Capability-degrade is also automatic: if the reflection MECHANISM is unavailable
//     (reflection tool disabled / transport or HTTP failure / no valid results envelope
//     written), batch() transparently falls back to script-execute and re-reads.
//   - `MCPWRAP_BENCH=1` — instrumentation: one stderr line per batch. OFF by default = zero
//     overhead. Single source of truth shared with the benchmark.

import { call, callDirect, callCli } from './client.mjs';
import { CAPABILITIES, discoverTools, pick, REFLECTION_TOOLS, request, UnityCapabilityError } from './tool-names.mjs';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const TMP = join(HERE, '.tmp');
const SCHEMA_VERSION = 1;
const REFLECT_TOOL = REFLECTION_TOOLS.call;
const DEFAULT_TIMEOUT_MS = 60000;

// RELAY 10s CONSTRAINT (Codex finding #9): the whole batch runs inside ONE editor-side call. If
// that call overruns the relay's ~10s window it gets re-delivered up to 10× (the classic hang).
// A batch executes every op in a single main-thread tick, so op COUNT is the proxy for duration.
// Measured: a 20-op read batch ≈ 0.76s; 20 asset-CREATE writes ≈ 2.5s. A cap of 50 keeps even
// write-heavy batches comfortably under 10s. When exceeded we REFUSE (and tell the caller to
// split) instead of issuing one oversized call that the relay would re-deliver.
// Override: opts.maxOps (per-call) or MCPWRAP_MAX_OPS (env). 0/unset → default.
const MAX_OPS_DEFAULT = 50;
export const MAX_OPS = Number(process.env.MCPWRAP_MAX_OPS) > 0 ? Number(process.env.MCPWRAP_MAX_OPS) : MAX_OPS_DEFAULT;

export const BENCH = process.env.MCPWRAP_BENCH === '1';
export const NO_REFLECTION = process.env.MCPWRAP_NO_REFLECTION === '1';

// The owned editor methods invoked by reflection, and the ALLOW-LIST that gates them.
// McpBatch.RunBatchFile = read-only batch (Lever 1/3); McpAssetBatch.RunAssetBatchFile =
// bulk asset-WRITE batch (Lever 4, Start/StopAssetEditing + one deferred Refresh).
export const BATCH_METHOD = { namespace: 'PlayDreams.MCP.Editor', typeName: 'McpBatch', methodName: 'RunBatchFile' };
export const ASSET_BATCH_METHOD = { namespace: 'PlayDreams.MCP.Editor', typeName: 'McpAssetBatch', methodName: 'RunAssetBatchFile' };
// CharacterPreview.RenderFile = one still picture for the character studio (character-preview.mjs).
export const CHARACTER_PREVIEW_METHOD = { namespace: 'PlayDreams.Characters.Editor', typeName: 'CharacterPreview', methodName: 'RenderFile' };
export const METHOD_ALLOW_LIST = new Set([
  'PlayDreams.Characters.Editor.CharacterPreview.RenderFile',
  'PlayDreams.MCP.Editor.McpBatch.RunBatchFile',
  'PlayDreams.MCP.Editor.McpAssetBatch.RunAssetBatchFile',
]);
export const methodKey = (m) => `${m.namespace}.${m.typeName}.${m.methodName}`;

export function buildBatchRequest(ops, { dryRun = false, continueOnError = false } = {}) {
  return { schemaVersion: SCHEMA_VERSION, dryRun, continueOnError, bench: BENCH, ops };
}

// Lever-4 asset-write request. `batched` toggles the Start/StopAssetEditing + single-Refresh
// convention (true) vs the status-quo full Refresh after every write op (false).
export function buildAssetBatchRequest(ops, { batched = true, continueOnError = false } = {}) {
  return { schemaVersion: SCHEMA_VERSION, batched, continueOnError, bench: BENCH, ops };
}

// Reflection-call args for an allow-listed STATIC method taking string parameters.
// (RunBatchFile(string inJsonPath, string outJsonPath) — schema confirmed via the reflection find tool.)
export function buildReflectionArgs(method, stringParams) {
  return {
    filter: { Namespace: method.namespace, TypeName: method.typeName, MethodName: method.methodName },
    knownNamespace: true,
    typeNameMatchLevel: 5,   // equals, ignoring case — unambiguous
    methodNameMatchLevel: 5, // equals, ignoring case
    parametersMatchLevel: 0, // method name is unique here; don't over-constrain
    inputParameters: stringParams.map((p) => ({ typeName: 'System.String', name: p.name, value: p.value })),
    executeInMainThread: true,
  };
}

// Transport selector. 'auto' → client.call() (direct-first + CLI fallback, honors FORCE_CLI);
// 'direct' → callDirect (pure direct, NO fallback — for clean benchmarking); 'cli' → callCli.
// opts.callFn (tests) replaces the transport.
async function callTool(tool, args, P, opts) {
  const merged = { ...opts, unityProjectPath: P, timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT_MS };
  if (opts.callFn) return opts.callFn(tool, args, merged);
  const t = opts.transport || 'auto';
  if (t === 'direct') return callDirect(tool, args, merged);
  if (t === 'cli') return callCli(tool, args, merged);
  return call(tool, args, merged);
}

// ---- the reflection arm (zero Roslyn) --------------------------------------
// ok === the reflection MECHANISM succeeded (a 2xx void return). Not the batch's logical ok —
// that is read from the results file by the caller.
export async function invokeEditorMethod(P, method, stringParams, opts = {}) {
  const key = methodKey(method);
  if (!METHOD_ALLOW_LIST.has(key))
    return { ok: false, callKind: 'rejected', reason: 'not-allow-listed', message: `method '${key}' is not allow-listed` };
  const r = await callTool(REFLECT_TOOL, buildReflectionArgs(method, stringParams), P, opts);
  return { ok: r.kind === 'success', callKind: r.kind, via: r.via, reason: r.reason, raw: r };
}

// ---- the C# exec arm (status-quo fallback; one Roslyn compile) ------------
// The exec tool is the one the plugin lists (opts.discover injectable); none listed => refused,
// nothing sent.
export async function invokeScriptExecute(P, inPath, outPath, opts = {}) {
  // forward slashes are valid in .NET File IO on Windows and dodge backslash escaping.
  const body = `PlayDreams.MCP.Editor.McpBatch.RunBatchFile("${inPath.replace(/\\/g, '/')}", "${outPath.replace(/\\/g, '/')}");`;
  const discover = opts.discover ?? ((o) => discoverTools(o));
  let req;
  try {
    req = request('exec', await discover({ ...opts, unityProjectPath: P }), { csharpCode: body, isMethodBody: true });
  } catch (e) {
    if (e instanceof UnityCapabilityError)
      return { ok: false, callKind: 'refused', reason: 'capability', message: e.message };
    throw e;
  }
  const r = await callTool(req.tool, req.args, P, opts);
  return { ok: r.kind === 'success', callKind: r.kind, via: r.via, reason: r.reason, raw: r };
}

export function readEnvelope(outPath) {
  try {
    const t = readFileSync(outPath, 'utf8');
    if (!t.trim()) return null;
    const j = JSON.parse(t);
    return j && typeof j.schemaVersion === 'number' ? j : null;
  } catch { return null; }
}

// Relay-10s guard: decide whether an ops array must be refused up front. Pure + exported so the
// cap logic (and its interaction with opts.maxOps / MCPWRAP_MAX_OPS) is unit-testable without a
// live editor.
export function checkOpsCap(ops, opts = {}) {
  const cap = Number(opts.maxOps) > 0 ? Number(opts.maxOps) : MAX_OPS;
  if (Array.isArray(ops) && ops.length > cap) {
    const message = `batch too large: ${ops.length} ops > cap ${cap}. The relay re-delivers any ` +
      `editor-side call that overruns ~10s; split into chunks of <=${cap} ops and issue them ` +
      `sequentially (do NOT retry the oversized call). Override the cap with opts.maxOps or MCPWRAP_MAX_OPS.`;
    return { refused: true, cap, message };
  }
  return { refused: false, cap, message: null };
}

// Which tools a batch may call, from the editor's own listing — no tool is called unless listed.
// A 1.x+ plugin (exec tool `csharp-exec`) has no reflection tools: straight to exec. A pre-1.0
// plugin uses the reflection tool only when listed, its exec tool as the fallback. Neither
// usable => UnityCapabilityError (nothing dispatched).
export function planBatchTools(listed, { wantReflection = true } = {}) {
  const tryPick = (c) => { try { return pick(listed, c); } catch { return null; } };
  const exec = tryPick(CAPABILITIES.exec.candidates);
  const reflect = wantReflection && exec !== 'csharp-exec' ? tryPick([REFLECT_TOOL]) : null;
  if (!reflect && !exec) throw new UnityCapabilityError([REFLECT_TOOL, ...CAPABILITIES.exec.candidates], listed);
  return { reflect, exec };
}

// ---- the public batch entrypoint -------------------------------------------
// Writes the op-list, invokes RunBatchFile by reflection through the direct-HTTP client
// (zero Roslyn), reads the results file back. Capability-degrades to script-execute when the
// reflection mechanism is unavailable. Returns:
//   { ok, result, via:'reflection'|'script-execute', degraded, degradeReason, transport, clientMs }
// `ok` is the batch's LOGICAL ok (every op succeeded); `result` is the full results envelope.
// Throws UnityCapabilityError (nothing written or dispatched) when the editor lists no usable tool.
export async function batch(P, ops, opts = {}) {
  // Relay-10s guard: refuse an oversized batch up front rather than issuing one editor call the
  // relay would re-deliver. The caller must split into <=cap chunks and issue them sequentially.
  const capCheck = checkOpsCap(ops, opts);
  if (capCheck.refused) {
    if (BENCH) process.stderr.write(`[MCPWRAP_BENCH] batch REFUSED ops=${ops.length} cap=${capCheck.cap}\n`);
    return { ok: false, result: null, via: 'refused', degraded: false, error: 'batch-too-large', cap: capCheck.cap, ops: ops.length, message: capCheck.message };
  }

  // Plan from the editor's listing BEFORE anything is written or dispatched (throws when unusable).
  const discover = opts.discover ?? ((o) => discoverTools(o));
  const listed = await discover({ ...opts, unityProjectPath: P });
  const wantReflection = !NO_REFLECTION && !opts.forceScriptExecute;
  const plan = planBatchTools(listed, { wantReflection });
  const execOpts = { ...opts, discover: async () => listed };

  const tmp = opts.tmpDir || TMP; // tests pass a temp dir so nothing lands in the package
  mkdirSync(tmp, { recursive: true });
  const tag = opts.tag || 'wrapbatch';
  const inPath = join(tmp, `${tag}-in.json`);
  const outPath = join(tmp, `${tag}-out.json`);
  writeFileSync(inPath, JSON.stringify(buildBatchRequest(ops, opts)));
  writeFileSync(outPath, '');

  const t0 = BENCH ? process.hrtime.bigint() : 0n;
  let via = 'reflection';
  let mech = null;
  let envelope = null;
  let degraded = false;
  let degradeReason = null;

  if (plan.reflect) {
    mech = await invokeEditorMethod(
      P, BATCH_METHOD,
      [{ name: 'inJsonPath', value: inPath }, { name: 'outJsonPath', value: outPath }],
      opts,
    );
    envelope = readEnvelope(outPath);
    if (!mech.ok || envelope === null) {
      degraded = true;
      degradeReason = !mech.ok ? `reflection-${mech.reason || mech.callKind}` : 'no-envelope';
    }
  } else {
    degraded = true;
    degradeReason = !wantReflection
      ? (NO_REFLECTION ? 'no-reflection-env' : 'force-script-execute')
      : 'reflection-not-listed';
  }

  // The exec fallback runs only when the plugin lists an exec tool (plan.exec).
  if (degraded && plan.exec) {
    via = 'script-execute';
    writeFileSync(outPath, '');
    mech = await invokeScriptExecute(P, inPath, outPath, execOpts);
    envelope = readEnvelope(outPath);
  }

  const clientMs = BENCH ? Math.round(Number(process.hrtime.bigint() - t0) / 1e6) : undefined;
  const ok = !!(envelope && envelope.ok === true);
  if (BENCH) {
    const editorMs = envelope && typeof envelope.benchMs === 'number' ? envelope.benchMs : null;
    process.stderr.write(`[MCPWRAP_BENCH] batch ops=${ops.length} via=${via}${degraded ? `(degraded:${degradeReason})` : ''} transport=${mech && mech.via} clientMs=${clientMs} editorMs=${editorMs}\n`);
  }
  return { ok, result: envelope, via, degraded, degradeReason, transport: mech && mech.via, mechanismOk: mech && mech.ok, clientMs };
}
