import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, medianOf, medianFrames, main } from './clip2-median.mjs';
import { makeTempDir } from './lib/test-tmp.mjs';

test('parseArgs collects inputs and validates flags', () => {
  assert.throws(() => parseArgs([]), /at least one input/);
  assert.throws(() => parseArgs(['a.rgb', '--nope', 'x']), /unknown flag/);
  assert.throws(() => parseArgs(['a.rgb', '--w']), /needs a value/);
  const a = parseArgs(['a.rgb', 'b.rgb', '--w', '4', '--h', '2', '--out', 'o.rgb']);
  assert.deepEqual(a.inputs, ['a.rgb', 'b.rgb']);
  assert.equal(a.w, 4);
  assert.equal(a.out, 'o.rgb');
});

test('medianOf handles odd and even counts', () => {
  assert.equal(medianOf([9, 1, 5]), 5);
  assert.equal(medianOf([1, 2, 3, 4]), 3); // rounded mean of the middle pair
});

test('medianFrames drops a value present in a minority of frames', () => {
  const dir = makeTempDir('clip2median-');
  const w = 2;
  const h = 2;
  const base = Buffer.alloc(w * h * 3, 100);
  const spoiled = Buffer.from(base);
  spoiled[0] = 255; // a "cursor" pixel in one frame only
  const paths = ['a', 'b', 'c'].map((n, i) => {
    const p = join(dir, `${n}.rgb`);
    writeFileSync(p, i === 1 ? spoiled : base);
    return p;
  });
  const out = medianFrames(paths, w, h, 1);
  assert.equal(out[0], 100);
  assert.equal(out.length, w * h * 3);
});

test('medianFrames keeps a value present in a majority of frames', () => {
  const dir = makeTempDir('clip2median-');
  const w = 1;
  const h = 1;
  const a = Buffer.from([10, 10, 10]);
  const b = Buffer.from([200, 200, 200]);
  const paths = [a, b, b].map((buf, i) => {
    const p = join(dir, `f${i}.rgb`);
    writeFileSync(p, buf);
    return p;
  });
  assert.equal(medianFrames(paths, w, h, 1)[0], 200);
});

test('medianFrames rejects a frame of the wrong size', () => {
  const dir = makeTempDir('clip2median-');
  const p = join(dir, 'bad.rgb');
  writeFileSync(p, Buffer.alloc(5));
  assert.throws(() => medianFrames([p], 2, 2, 1), /expected/);
});

test('main writes the median to --out', () => {
  const dir = makeTempDir('clip2median-');
  const p = join(dir, 'a.rgb');
  writeFileSync(p, Buffer.from([7, 8, 9]));
  const o = join(dir, 'o.rgb');
  const r = main([p, '--w', '1', '--h', '1', '--out', o]);
  assert.equal(r.frames, 1);
  assert.deepEqual(Array.from(readFileSync(o)), [7, 8, 9]);
});
