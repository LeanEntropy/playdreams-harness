#!/usr/bin/env node
// verify.mjs — correctness + fallback proof for mcp-wrap/client.mjs (Lever 2, deliverable 3).
//
// (i)   direct-HTTP results match the CLI's results for sample ops (byte-for-byte where the
//       payload is deterministic; semantic where a field may tick).
// (ii)  force a fallback (bad direct URL) and confirm `call()` transparently spawns the CLI
//       and STILL returns the correct result.
// (iii) confirm the editor connection/state is unaffected (edit mode, not playing/compiling).
//
// The sample and play-state tools are the ones the installed plugin lists (tool-names.mjs:
// `rql-query` on 1.x+, the per-action state tool on older plugins); none listed => stop.
// Shells out to the pinned CLI for the reference side; uses the wrapper for the direct side.
// Read-only ops only — never touches play mode or any upstream file.
//
// Requires a running Unity editor with the MCP relay reachable — NOT run as part of unit tests.

import { call, callDirect, resolveConnection, resolveDefaultProjectPath, closeAgents, spawnCli } from './client.mjs';
import { discoverTools, parsePlayState, request } from './tool-names.mjs';

// unity-mcp-cli reads the project-scoped editor relay token; every other secret is scrubbed.
const UNITY_KEEP = ['UNITY_MCP_*'];

const P = resolveDefaultProjectPath();
const OPTS = { unityProjectPath: P };
let failures = 0;
const ok = (c, msg) => { console.log(`${c ? '[V]' : '[X]'} ${msg}`); if (!c) failures++; };

// Reference: the literal stdout JSON of `unity-mcp-cli run-tool <tool> --raw` (status quo).
function cliRaw(tool, args = {}, { system = false } = {}) {
  const sub = system ? 'run-system-tool' : 'run-tool';
  const r = spawnCli([sub, tool, '--path', P, '--input', JSON.stringify(args), '--timeout', '30000', '--raw'], { encoding: 'utf8', keepEnv: UNITY_KEEP });
  try { return JSON.parse((r.stdout || '').trim()); } catch { return (r.stdout || '').trim(); }
}

async function main() {
  console.log(`mcp-wrap verify — project ${P}`);
  console.log(`resolved: ${JSON.stringify(resolveConnection(OPTS))}\n`);

  let sample, state;
  try {
    const listed = await discoverTools(OPTS);
    sample = request('verifySample', listed);
    state = request('playStateGet', listed);
  } catch (e) {
    ok(false, e.message);
    closeAgents();
    process.exit(1);
  }
  console.log(`sample tool: ${sample.tool}; play-state tool: ${state.tool}\n`);
  const editorState = async () => {
    const r = await callDirect(state.tool, state.args, OPTS);
    return r.kind === 'success' ? parsePlayState(r.data) : null;
  };

  // (iii-pre) editor state snapshot BEFORE
  const sb = await editorState();
  ok(sb && sb.isPlaying === false && sb.isCompiling !== true, `editor clean before: isPlaying=${sb?.isPlaying} isCompiling=${sb?.isCompiling}`);

  // (i) the sample read, direct vs CLI (deterministic in clean edit mode)
  const sDirect = await callDirect(sample.tool, sample.args, OPTS);
  const sCli = cliRaw(sample.tool, sample.args);
  ok(sDirect.kind === 'success', `${sample.tool} direct succeeded`);
  ok(JSON.stringify(sDirect.data) === JSON.stringify(sCli), `${sample.tool} direct === CLI (byte-for-byte)`);

  // (i) byte-for-byte: ping (system tool, constant "pong")
  const pDirect = await callDirect('ping', {}, { ...OPTS, system: true });
  const pCli = cliRaw('ping', {}, { system: true });
  ok(JSON.stringify(pDirect.data) === JSON.stringify(pCli), 'ping direct === CLI (byte-for-byte)');

  // (i) semantic: the play state agrees between direct and CLI
  const esCli = parsePlayState(cliRaw(state.tool, state.args));
  ok(esCli && sb && esCli.isPlaying === sb.isPlaying, `${state.tool} isPlaying agrees (semantic)`);

  // (ii) FORCED FALLBACK: bad direct URL (dead port) → direct fails → CLI fallback recovers.
  const badOpts = { ...OPTS, url: 'http://localhost:1' }; // nothing listens on :1 → ECONNREFUSED
  const directOnly = await callDirect(sample.tool, sample.args, { ...badOpts, noFallback: true });
  ok(directOnly.kind === 'failure' && directOnly.reason === 'connection-refused', `direct to bad url failed as expected (reason=${directOnly.reason})`);
  // noHealthGate forces the INLINE fallback branch: direct is attempted, fails, then falls
  // back to the CLI (which resolves via --path/config, not the bad url) and records the reason.
  const recovered = await call(sample.tool, sample.args, { ...badOpts, noHealthGate: true });
  ok(recovered.kind === 'success' && recovered.via === 'cli', `fallback took the CLI path (via=${recovered.via})`);
  ok(recovered.fellBackFrom === 'connection-refused', `fallback recorded the direct failure reason (fellBackFrom=${recovered.fellBackFrom})`);
  ok(JSON.stringify(recovered.data) === JSON.stringify(sCli), 'fallback result === CLI result (transparent + correct)');
  // also confirm the health-gate path routes to CLI when the probe says the direct path is down
  const gated = await call(sample.tool, sample.args, badOpts); // health probe to bad url fails → cli(unhealthy)
  ok(gated.kind === 'success' && gated.via === 'cli', `health-gate routed to CLI when direct unhealthy (via=${gated.via})`);

  // (ii-b) bad TOKEN: server authOption=none so the call still succeeds directly — documents
  // that token mismatch is NOT a fallback trigger here (mirrors CLI: server ignores the bearer).
  const badTok = await callDirect('ping', {}, { ...OPTS, system: true, token: 'WRONG-TOKEN' });
  ok(badTok.kind === 'success', 'bad token still succeeds (authOption=none — server-side, matches CLI semantics)');

  // (iii-post) editor state snapshot AFTER — must be unchanged
  const sa = await editorState();
  ok(sa && sa.isPlaying === false && sa.isCompiling !== true, `editor clean after: isPlaying=${sa?.isPlaying} isCompiling=${sa?.isCompiling}`);

  console.log(`\n${failures === 0 ? '[V] ALL CHECKS PASSED' : `[X] ${failures} CHECK(S) FAILED`}`);
  closeAgents();
  process.exit(failures === 0 ? 0 : 1);
}
main();
