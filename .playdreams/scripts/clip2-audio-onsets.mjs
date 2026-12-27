#!/usr/bin/env node
// Onset detection over a mono 16-bit PCM WAV, used as a millisecond-accurate
// event clock for reference footage. Video at 30 fps can only place an event
// within 33 ms; audio at 48 kHz places its attack far tighter.
//
//   node clip2-audio-onsets.mjs --wav a.wav --hop 0.005 --out onsets.json
//
// Method: per-hop RMS in dB, then a rising-edge detector — an onset is a hop
// whose dB exceeds the trailing median of the last `window` hops by `--rise` dB
// and which is a local peak, with a `--refractory` guard so one attack yields
// one onset. Pure Node, no deps.

import "./lib/script-run.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function parseWav(buf) {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("not a RIFF/WAVE file");
  }
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      data = buf.subarray(body, Math.min(body + size, buf.length));
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error("missing fmt or data chunk");
  if (fmt.bitsPerSample !== 16)
    throw new Error(`only 16-bit PCM supported, got ${fmt.bitsPerSample}`);
  return { ...fmt, data };
}

export function rmsFrames(wav, hopS) {
  const hop = Math.max(1, Math.round(wav.sampleRate * hopS));
  const ch = wav.channels;
  const total = Math.floor(wav.data.length / 2 / ch);
  const n = Math.floor(total / hop);
  const out = new Float64Array(n);
  for (let f = 0; f < n; f += 1) {
    let sum = 0;
    for (let i = 0; i < hop; i += 1) {
      const s = wav.data.readInt16LE((f * hop + i) * ch * 2) / 32768;
      sum += s * s;
    }
    const rms = Math.sqrt(sum / hop);
    out[f] = 20 * Math.log10(rms + 1e-9);
  }
  return out;
}

export function median(arr) {
  const s = Array.from(arr).sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function detectOnsets(
  db,
  hopS,
  { rise = 9, window = 40, refractory = 0.08, floor = -60 } = {},
) {
  const onsets = [];
  const guard = Math.round(refractory / hopS);
  let last = -Infinity;
  for (let i = window; i < db.length - 1; i += 1) {
    if (db[i] < floor) continue;
    if (i - last <= guard) continue;
    const base = median(db.subarray(i - window, i));
    if (db[i] - base < rise) continue;
    if (db[i] < db[i - 1]) continue; // must be rising
    // peak within the next few hops decides the reported strength
    let peak = db[i];
    for (let j = i; j < Math.min(db.length, i + guard); j += 1) if (db[j] > peak) peak = db[j];
    onsets.push({
      timeS: +(i * hopS).toFixed(4),
      db: +db[i].toFixed(2),
      riseDb: +(db[i] - base).toFixed(2),
      peakDb: +peak.toFixed(2),
    });
    last = i;
  }
  return onsets;
}

export function parseArgs(argv) {
  const out = { hop: 0.005, rise: 9, window: 40, refractory: 0.08 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) throw new Error(`flag --${key} needs a value`);
    if (["hop", "rise", "window", "refractory"].includes(key)) out[key] = Number(val);
    else if (["wav", "out"].includes(key)) out[key] = val;
    else throw new Error(`unknown flag --${key}`);
    i += 1;
  }
  if (!out.wav) throw new Error("--wav is required");
  return out;
}

export function main(argv) {
  const args = parseArgs(argv);
  const wav = parseWav(readFileSync(args.wav));
  const db = rmsFrames(wav, args.hop);
  const onsets = detectOnsets(db, args.hop, args);
  const result = {
    schemaVersion: 1,
    wav: args.wav,
    sampleRate: wav.sampleRate,
    channels: wav.channels,
    durationS: +(wav.data.length / 2 / wav.channels / wav.sampleRate).toFixed(3),
    hopS: args.hop,
    params: { rise: args.rise, window: args.window, refractory: args.refractory },
    onsetCount: onsets.length,
    onsets,
  };
  if (args.out) writeFileSync(args.out, JSON.stringify(result, null, 2));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const r = main(process.argv.slice(2));
    console.log(`duration=${r.durationS}s onsets=${r.onsetCount}`);
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
