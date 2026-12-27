import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  detectOnsets,
  main,
  median,
  parseArgs,
  parseWav,
  rmsFrames,
} from "./clip2-audio-onsets.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function makeWav(samples, sampleRate = 48000, channels = 1) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => {
    data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s * 32767))), i * 2);
  });
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVE", 8, "ascii");
  head.write("fmt ", 12, "ascii");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(sampleRate, 24);
  head.writeUInt32LE(sampleRate * channels * 2, 28);
  head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "ascii");
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

test("parseWav reads fmt and data, rejects non-WAV and non-16-bit", () => {
  const w = parseWav(makeWav([0, 0, 0, 0]));
  assert.equal(w.sampleRate, 48000);
  assert.equal(w.channels, 1);
  assert.equal(w.data.length, 8);
  assert.throws(() => parseWav(Buffer.alloc(64)), /not a RIFF/);
  const bad = makeWav([0, 0]);
  bad.writeUInt16LE(8, 34); // bitsPerSample = 8
  assert.throws(() => parseWav(bad), /only 16-bit/);
});

test("rmsFrames returns dB per hop, quiet is very negative", () => {
  const wav = parseWav(makeWav(new Array(4800).fill(0)));
  const db = rmsFrames(wav, 0.01); // 480 samples per hop
  assert.equal(db.length, 10);
  assert.ok(db[0] < -100);
});

test("median handles odd and even lengths", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});

test("detectOnsets finds one onset per attack and respects the refractory guard", () => {
  const hop = 0.005;
  const db = new Float64Array(200).fill(-40);
  for (let i = 100; i < 110; i += 1) db[i] = -10; // one loud burst
  const on = detectOnsets(db, hop, { rise: 9, window: 40, refractory: 0.08, floor: -60 });
  assert.equal(on.length, 1);
  assert.equal(on[0].timeS, 0.5);
  assert.ok(on[0].riseDb >= 9);
});

test("detectOnsets ignores steady loud audio with no rise", () => {
  const db = new Float64Array(200).fill(-10);
  assert.equal(detectOnsets(db, 0.005).length, 0);
});

test("parseArgs validates flags", () => {
  assert.throws(() => parseArgs([]), /--wav is required/);
  assert.throws(() => parseArgs(["--wav", "a", "--bad", "b"]), /unknown flag/);
  assert.throws(() => parseArgs(["--wav"]), /needs a value/);
  assert.equal(parseArgs(["--wav", "a.wav", "--rise", "12"]).rise, 12);
});

test("main runs end to end over a synthetic clip", () => {
  const dir = makeTempDir("clip2audio-");
  const p = join(dir, "a.wav");
  const n = 48000;
  const s = new Array(n)
    .fill(0)
    .map((_, i) => (i > 24000 && i < 26000 ? Math.sin(i * 0.1) * 0.5 : 0.0005 * Math.sin(i * 0.1)));
  writeFileSync(p, makeWav(s));
  const r = main(["--wav", p, "--hop", "0.005"]);
  assert.equal(r.durationS, 1);
  assert.equal(r.onsetCount, 1);
  assert.ok(Math.abs(r.onsets[0].timeS - 0.5) < 0.02);
});
