// Reusable Android frame capture + blank/content discriminator — the anti-false-pass primitive shared
// by the Tier-1 launch smoke (local-launch-smoke.mjs) and any future device-matrix walk.
//
// The load-bearing rule: a launch that renders a SURFACE but not real game pixels is exactly the false
// PASS Firebase Robo gave a field project (three unlaunchable AABs shipped "green"). So the discriminator
// asserts CONTENT, not liveness — and it does NOT trust stddev: a smooth gradient background or a
// system overlay band inflates luma stddev while the game surface is blank. The reliable signals are
// DISTINCT-COLOR-COUNT and EDGE-DENSITY — real content (tiles, glyphs, buttons, text) has hundreds of
// quantized colors AND plentiful sharp edges; a blank/gradient frame has few of each. Content requires
// BOTH high, so the blank-render bug fails even when stddev looks "busy" (stddev is reported, never
// trusted). Pure decode/analyze so it unit-tests with generated PNG fixtures, ZERO device/network.
import zlib from "node:zlib";
import { spawnSync } from "./lib/env-child.mjs";

// Default blank-frame thresholds. Overridable per-project (B3) via analyze opts so a legitimately
// minimal splash can be tuned without weakening the general gate.
export const DEFAULT_MIN_COLORS = 48;
export const DEFAULT_MIN_EDGE_DENSITY = 0.015;
// No setting goes below this. A smooth gradient has no edges at all, so at 0 it would pass as a game.
export const LOWEST_MIN_EDGE_DENSITY = 0.006;

// Minimal PNG decoder for what `adb exec-out screencap -p` emits — 8-bit, non-interlaced, colorType
// 2 (RGB) / 6 (RGBA) / 0 (gray) / 4 (gray+alpha). Returns { width, height, channels, data } of
// defiltered raw samples. No deps beyond node:zlib. CRCs are not validated (screencap output is
// trusted); THROWS on anything structurally unexpected so a decode failure is loud, never a silent
// "looks fine".
export function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) throw new Error("not a PNG");
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const dataStart = off + 8;
    if (type === "IHDR") {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === "IDAT") {
      idat.push(buf.subarray(dataStart, dataStart + len));
    } else if (type === "IEND") {
      break;
    }
    off = dataStart + len + 4; // skip data + CRC
  }
  if (bitDepth !== 8) throw new Error(`unsupported bitDepth ${bitDepth}`);
  if (interlace !== 0) throw new Error("interlaced PNG unsupported");
  const channels =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (!channels) throw new Error(`unsupported colorType ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = channels;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  let ri = 0;
  for (let y = 0; y < height; y++) {
    const ft = raw[ri++];
    const o = y * stride;
    const po = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const rv = raw[ri++];
      const a = x >= bpp ? out[o + x - bpp] : 0;
      const b = y > 0 ? out[po + x] : 0;
      const c = x >= bpp && y > 0 ? out[po + x - bpp] : 0;
      let v;
      switch (ft) {
        case 0:
          v = rv;
          break;
        case 1:
          v = rv + a;
          break;
        case 2:
          v = rv + b;
          break;
        case 3:
          v = rv + ((a + b) >> 1);
          break;
        case 4:
          v = rv + paeth(a, b, c);
          break;
        default:
          throw new Error(`bad filter ${ft}`);
      }
      out[o + x] = v & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

// Is a decoded frame BLANK/near-uniform (no discernible game content)? Grid-samples (~cap points),
// counts distinct 4-bit-quantized colors and horizontal edge density, and reports luma stddev for
// visibility only. A frame is "content" ONLY when BOTH distinct-colors AND edge-density clear their
// thresholds — so a busy gradient (high stddev, few colors, no edges) still reads BLANK. This is the
// check that fails the Test-Lab-false-passing blank AAB.
export function analyzeFrame({ width, height, channels, data }, opts = {}) {
  const {
    cap = 200000,
    minColors = DEFAULT_MIN_COLORS,
    minEdgeDensity = DEFAULT_MIN_EDGE_DENSITY,
  } = opts;
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / cap)));
  const colors = new Set();
  let n = 0;
  let sum = 0;
  let sumSq = 0;
  let edges = 0;
  let edgePairs = 0;
  for (let y = 0; y < height; y += step) {
    let prev = -1;
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * channels;
      const r = data[i];
      const g = channels >= 3 ? data[i + 1] : r;
      const b = channels >= 3 ? data[i + 2] : r;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      sum += luma;
      sumSq += luma * luma;
      n++;
      colors.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
      if (prev >= 0) {
        edgePairs++;
        if (Math.abs(luma - prev) > 24) edges++;
      }
      prev = luma;
    }
  }
  const mean = n ? sum / n : 0;
  const stddev = Math.sqrt(Math.max(0, n ? sumSq / n - mean * mean : 0));
  const uniqueColors = colors.size;
  const edgeDensity = edgePairs ? edges / edgePairs : 0;
  const colorsHigh = uniqueColors >= minColors;
  const edgesHigh = edgeDensity >= minEdgeDensity;
  const isBlank = !(colorsHigh && edgesHigh);
  return {
    width,
    height,
    samples: n,
    mean: +mean.toFixed(1),
    stddev: +stddev.toFixed(2),
    uniqueColors,
    edgeDensity: +edgeDensity.toFixed(4),
    isBlank,
  };
}

// ── impure capture (injectable runner for tests; no real device in unit tests) ──

function defaultRun(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts });
  return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr, error: r.error };
}

// Grab a single frame via `adb -s <serial> exec-out screencap -p`. Returns { ok, buffer } or
// { ok:false, error }. A too-small payload (<1 KB) is treated as a failed capture, not a valid frame.
export function captureFrame(adb, serial, { runImpl = defaultRun } = {}) {
  const r = runImpl(adb, ["-s", serial, "exec-out", "screencap", "-p"], { encoding: "buffer" });
  const buf = r.stdout;
  if (r.code !== 0 || !buf || buf.length < 1000) {
    return { ok: false, error: `screencap failed (code ${r.code}, ${buf ? buf.length : 0} bytes)` };
  }
  return { ok: true, buffer: Buffer.isBuffer(buf) ? buf : Buffer.from(buf) };
}

// Capture + decode + analyze in one shot. Returns { ok:true, buffer, analysis } or { ok:false, error }.
export function captureAndAnalyze(adb, serial, opts = {}) {
  const cap = captureFrame(adb, serial, opts);
  if (!cap.ok) return { ok: false, error: cap.error };
  try {
    const analysis = analyzeFrame(decodePng(cap.buffer), opts);
    return { ok: true, buffer: cap.buffer, analysis };
  } catch (e) {
    return { ok: false, error: `decode/analyze failed: ${String(e?.message || e)}` };
  }
}
