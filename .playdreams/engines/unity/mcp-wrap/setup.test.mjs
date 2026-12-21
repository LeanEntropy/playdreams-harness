import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generatePortFromDirectory } from './client.mjs';
import { bootstrapArgs, isModernPlugin } from './setup.mjs';

test('reflection-enable is skipped only when the listing proves a csharp-exec plugin', async () => {
  assert.equal(await isModernPlugin('/p', async () => new Set(['csharp-exec', 'rql-query'])), true);
  assert.equal(await isModernPlugin('/p', async () => new Set(['script-execute'])), false);
  assert.equal(await isModernPlugin('/p', async () => null), false, 'unreadable listing is not proof');
});

// unity-mcp-cli 0.91 and 1.x both declare bootstrap-local --url/--token as REQUIRED options.
test('bootstrap-local always gets --url and --token; the plugin host + token are kept', () => {
  const a = bootstrapArgs('/p', { host: 'http://localhost:29812', token: 'tok' });
  assert.deepEqual(a, ['bootstrap-local', '--path', '/p', '--url', 'http://localhost:29812', '--token', 'tok']);
});

test('no config: the deterministic port and a generated token', () => {
  const a = bootstrapArgs('/p', null);
  assert.equal(a[4], `http://localhost:${generatePortFromDirectory('/p')}`);
  assert.equal(a[5], '--token');
  assert.ok(a[6].length >= 16);
});
