import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONSOLE_SNIPPET, consoleCounts, parseConsoleCounts } from './console.mjs';
import { waitIdle } from './tool-names.mjs';

// The script-execute result shape observed on plugin 1.7.1 (6000.3.1f1, DriftHero).
const envelope = (text) => ({ content: [{ type: 'text', text: `System.String: "${text}"` }] });

test('parseConsoleCounts reads counts and error first-lines from the 1.x envelope', () => {
  const c = parseConsoleCounts(
    envelope("errors=2 warnings=1 logs=1 || E: Assembly 'A.dll' will not be loaded due to errors: || E: Boom"),
  );
  assert.deepEqual(c, {
    errors: 2,
    warnings: 1,
    logs: 1,
    messages: ["Assembly 'A.dll' will not be loaded due to errors:", 'Boom'],
  });
});

test('parseConsoleCounts: the plugin\'s own failed-call reports (N) are listed apart, not counted', () => {
  // Live plugin 2.0.1: an rql-query in flight when the domain reload began left 4 such entries.
  const c = parseConsoleCounts(
    envelope(
      "errors=3 warnings=0 logs=1 || N: ThreadAbortException: Thread was being aborted. || E: Assets\\\\A.cs(1,35): error CS0029: x || N: fail: Tool execution failed for 'RQL / Query'",
    ),
  );
  assert.equal(c.errors, 1);
  assert.equal(c.messages.length, 1);
  assert.match(c.messages[0], /error CS0029/);
  assert.equal(c.toolNoise.length, 2);
});

test('CONSOLE_SNIPPET never tags a compile error as tool noise', () => {
  assert.match(CONSOLE_SNIPPET, /!full\.Contains\(": error CS"\) && \(/);
});

test('parseConsoleCounts: no counts line is null (fail closed)', () => {
  assert.equal(parseConsoleCounts(envelope('something else')), null);
  assert.equal(parseConsoleCounts(null), null);
});

const listing = (...tools) => ({ discover: async () => new Set(tools) });

test('consoleCounts: errors fail, zero passes, a failed call is not a pass', async () => {
  const fake = (text) => async (tool, args) => {
    assert.equal(tool, 'script-execute');
    assert.equal(args.csharpCode, CONSOLE_SNIPPET);
    return { kind: 'success', data: envelope(text) };
  };
  const pre = listing('script-execute');
  assert.equal((await consoleCounts(fake('errors=0 warnings=3 logs=0'), {}, pre)).ok, true);
  assert.equal((await consoleCounts(fake('errors=1 warnings=0 logs=0 || E: x'), {}, pre)).ok, false);
  const down = await consoleCounts(async () => ({ kind: 'failure', reason: 'timeout' }), {}, pre);
  assert.equal(down.ok, false);
  assert.match(down.reason, /timeout/);
});

test('consoleCounts runs through csharp-exec when the plugin lists it', async () => {
  const seen = [];
  const call = async (tool) => {
    seen.push(tool);
    return { kind: 'success', data: envelope('errors=0 warnings=0 logs=0') };
  };
  const r = await consoleCounts(call, {}, listing('csharp-exec', 'script-execute'));
  assert.equal(r.ok, true);
  assert.deepEqual(seen, ['csharp-exec']);
});

// Live plugin 2.0.1: a refresh returns ~0.4 s before its compile starts; reading the console then
// gave errors=0 with a broken script in Assets (2026-12-02). The count waits for an idle editor.
test('consoleCounts reads the console only after isCompiling reads false on consecutive polls', async () => {
  const states = ['false', 'true', 'true', 'false', 'false', 'false'];
  const seen = [];
  const call = async (tool, args) => {
    seen.push(tool);
    if (tool === 'rql-query') {
      assert.match(args.query, /isCompiling/);
      const v = states.shift() ?? 'false';
      return { kind: 'success', data: { content: [{ type: 'text', text: `1 result\nisPlaying|isPaused|isCompiling\nfalse|false|${v}` }] } };
    }
    return { kind: 'success', data: envelope('errors=1 warnings=0 logs=0 || E: CS0029') };
  };
  const settle = (c, o, l) => waitIdle(c, o, l, { intervalMs: 0 });
  const r = await consoleCounts(call, {}, { ...listing('csharp-exec', 'rql-query'), settle });
  assert.equal(r.errors, 1);
  assert.deepEqual(seen, ['rql-query', 'rql-query', 'rql-query', 'rql-query', 'rql-query', 'rql-query', 'csharp-exec']);
});

test('consoleCounts fails closed, without reading, when the editor never goes idle', async () => {
  const seen = [];
  const call = async (tool) => {
    seen.push(tool);
    return { kind: 'failure', reason: 'relay 401 during reload' };
  };
  const settle = (c, o, l) => waitIdle(c, o, l, { intervalMs: 0, timeoutMs: 5 });
  const r = await consoleCounts(call, {}, { ...listing('csharp-exec', 'rql-query'), settle });
  assert.equal(r.ok, false);
  assert.match(r.reason, /still compiling/);
  assert.ok(!seen.includes('csharp-exec'));
});

test('consoleCounts refuses, sending nothing, when no exec tool is listed', async () => {
  let calls = 0;
  const call = async () => {
    calls++;
    return { kind: 'success' };
  };
  for (const discover of [async () => null, async () => new Set(['rql-query'])]) {
    const r = await consoleCounts(call, {}, { discover });
    assert.equal(r.ok, false);
    assert.match(r.reason, /csharp-exec, script-execute/);
  }
  assert.equal(calls, 0);
});
