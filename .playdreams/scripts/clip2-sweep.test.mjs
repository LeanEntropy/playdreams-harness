import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, signature, dist, lumaStats, cluster, runsOf, main } from './clip2-sweep.mjs';
import { makeTempDir } from './lib/test-tmp.mjs';

test('parseArgs requires --raw and rejects unknown flags', () => {
  assert.throws(() => parseArgs([]), /--raw is required/);
  assert.throws(() => parseArgs(['--raw', 'a', '--nope', 'b']), /unknown flag/);
  assert.throws(() => parseArgs(['--raw']), /needs a value/);
  const a = parseArgs(['--raw', 'x.raw', '--w', '4', '--h', '4', '--join', '7']);
  assert.equal(a.raw, 'x.raw');
  assert.equal(a.w, 4);
  assert.equal(a.join, 7);
});

test('signature averages each grid cell', () => {
  // 2x2 image, 2x2 grid => each cell is one pixel
  const px = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const sig = signature(px, 2, 2, 2, 2);
  assert.deepEqual(Array.from(sig), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test('dist is 0 for identical and rms-per-pixel otherwise', () => {
  assert.equal(dist(new Float64Array([1, 2, 3]), new Float64Array([1, 2, 3])), 0);
  const d = dist(new Float64Array([0, 0, 0]), new Float64Array([3, 4, 0]));
  assert.equal(+d.toFixed(4), 5);
});

test('lumaStats reports min/max/mean/spread', () => {
  const px = Buffer.from([0, 0, 0, 255, 255, 255]);
  const s = lumaStats(px);
  assert.equal(s.min, 0);
  assert.equal(s.max, 255);
  assert.equal(s.spread, 255);
  assert.equal(s.mean, 127.5);
});

test('cluster groups near frames and splits far ones', () => {
  const s = (v) => new Float64Array([v, v, v]);
  const { clusters, assign } = cluster([s(0), s(1), s(100), s(101)], 10);
  assert.equal(clusters.length, 2);
  assert.deepEqual(Array.from(assign), [0, 0, 1, 1]);
});

test('runsOf collapses consecutive identical assignments', () => {
  const runs = runsOf(Int32Array.from([0, 0, 1, 0]));
  assert.equal(runs.length, 3);
  assert.deepEqual(runs[0], { cluster: 0, from: 0, to: 1, len: 2 });
  assert.deepEqual(runs[2], { cluster: 0, from: 3, to: 3, len: 1 });
});

test('main reads a raw stack end to end', () => {
  const dir = makeTempDir('clip2sweep-');
  const raw = join(dir, 'f.raw');
  const w = 2;
  const h = 2;
  const black = Buffer.alloc(w * h * 3, 0);
  const white = Buffer.alloc(w * h * 3, 255);
  writeFileSync(raw, Buffer.concat([black, black, white]));
  const r = main(['--raw', raw, '--w', String(w), '--h', String(h), '--fps', '10', '--grid', '2']);
  assert.equal(r.frames, 3);
  assert.equal(r.clusters.length, 2);
  assert.equal(r.runs.length, 2);
  assert.equal(r.runs[1].fromS, 0.2);
  assert.equal(r.luma[2].mean, 255);
});

test('main rejects a stack that is not a whole number of frames', () => {
  const dir = makeTempDir('clip2sweep-');
  const raw = join(dir, 'bad.raw');
  writeFileSync(raw, Buffer.alloc(7));
  assert.throws(() => main(['--raw', raw, '--w', '2', '--h', '2']), /whole number/);
});
