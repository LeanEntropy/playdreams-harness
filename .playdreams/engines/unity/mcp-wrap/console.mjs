// mcp-wrap/console.mjs — the authoritative Unity console count for unity-validate.
//
// WHY: plugin 1.x has no per-action console tool, and its RQL `console` source only holds entries the
// plugin captured after it started — on a real project (DriftHero, 6000.3.1f1 + plugin 1.7.1) it
// listed the compile warnings but MISSED both assembly-load errors the Console window showed, so a
// validate built on it false-passes. Unity's own `UnityEditor.LogEntries` (what the Console window
// draws from) is the authority; this reads it through the C# exec tool the plugin lists
// (`csharp-exec`, or `script-execute` on older plugins), picked by tool-names.mjs.

import { discoverTools, request, UnityCapabilityError, waitIdle } from './tool-names.mjs';

// LogEntry.mode bits that the Console window shows as errors (Error, Assert, Fatal,
// AssetImportError, ScriptingError, ScriptCompileError, ScriptingException, GraphCompileError,
// ScriptingAssertion, VisualScriptingError).
export const ERROR_MODE_MASK =
  1 | 2 | 16 | 64 | 256 | 2048 | 131072 | 1048576 | 2097152 | 4194304;

export const CONSOLE_SNIPPET = [
  'var f = System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static;',
  'var le = System.Type.GetType("UnityEditor.LogEntries, UnityEditor");',
  'var et = System.Type.GetType("UnityEditor.LogEntry, UnityEditor");',
  'var c = new object[] { 0, 0, 0 };',
  'le.GetMethod("GetCountsByType", f).Invoke(null, c);',
  'var sb = new System.Text.StringBuilder("errors=" + c[0] + " warnings=" + c[1] + " logs=" + c[2]);',
  'int n = (int)le.GetMethod("StartGettingEntries", f).Invoke(null, null);',
  'var e = System.Activator.CreateInstance(et);',
  'for (int i = 0; i < n; i++) {',
  '  le.GetMethod("GetEntryInternal", f).Invoke(null, new object[] { i, e });',
  `  if (((int)et.GetField("mode").GetValue(e) & ${ERROR_MODE_MASK}) == 0) continue;`,
  '  var full = (string)et.GetField("message").GetValue(e);',
  '  var m = full.Split((char)10)[0];',
  // The plugin's report of one of ITS OWN failed tool calls (a call refused mid-compile, or aborted by
  // the domain reload) says nothing about the project: tagged N, not counted. Never a compile error.
  '  bool noise = !full.Contains(": error CS") && (full.Contains("Tool execution failed for") || full.Contains("Failed to run tool") ||',
  '    ((m.StartsWith("ThreadAbortException") || m.StartsWith("ToolUnavailableException")) && full.Contains("com.IvanMurzak.McpPlugin")));',
  '  sb.Append((noise ? " || N: " : " || E: ") + m);',
  '}',
  'le.GetMethod("EndGettingEntries", f).Invoke(null, null);',
  'sb.ToString()',
].join('\n');

// Pure: the snippet's text result (possibly wrapped in the MCP content envelope) -> counts.
// Unreadable => null (the caller fails closed).
export function parseConsoleCounts(data) {
  const text =
    typeof data === 'string'
      ? data
      : Array.isArray(data?.content)
        ? data.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
        : JSON.stringify(data ?? '');
  const m = /errors=(\d+) warnings=(\d+) logs=(\d+)/.exec(text);
  if (!m) return null;
  const parts = text.split(/ \|\| ([EN]): /);
  const errors = [];
  const toolNoise = [];
  for (let i = 1; i + 1 < parts.length; i += 2)
    (parts[i] === 'N' ? toolNoise : errors).push(parts[i + 1].replace(/"\s*$/, '').trim());
  return {
    errors: Number(m[1]) - toolNoise.length,
    warnings: Number(m[2]),
    logs: Number(m[3]),
    messages: errors,
    ...(toolNoise.length ? { toolNoise } : {}),
  };
}

// `discover` (injectable) yields the plugin's tool listing; no exec tool listed => refused, nothing sent.
// The count is read only once the editor is idle (waitIdle): mid-compile it is the old console.
export async function consoleCounts(
  call,
  opts = {},
  { discover = (o) => discoverTools(o, { callTool: call }), settle = waitIdle } = {},
) {
  let req;
  let listed;
  try {
    listed = await discover(opts);
    req = request('exec', listed, { csharpCode: CONSOLE_SNIPPET });
  } catch (e) {
    if (e instanceof UnityCapabilityError) return { ok: false, reason: e.message };
    throw e;
  }
  const idle = await settle(call, opts, listed);
  if (!idle.ok) return { ok: false, reason: idle.reason };
  const r = await call(req.tool, req.args, opts);
  if (r?.kind !== 'success') return { ok: false, reason: `${req.tool}: ${r?.reason ?? 'failed'}` };
  const counts = parseConsoleCounts(r.data);
  if (!counts) return { ok: false, reason: 'console counts unreadable (fail closed)' };
  return { ok: counts.errors === 0, ...counts };
}
