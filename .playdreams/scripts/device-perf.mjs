// device-perf — Source 2 of the representative-renderer perf gate (plan v2 §6.1): OS-level,
// ENGINE-INDEPENDENT measurement of a packaged build running on a real device, so an engine counter
// that lies does not pass on its own.
//
// Three collectors, all through adb, all parsed here as PURE functions over captured text:
//   `dumpsys gfxinfo <pkg> framestats` — per-frame timing including the GPU-completion bucket
//   `dumpsys meminfo <pkg>`            — peak resident PSS
//   `dumpsys SurfaceFlinger --latency` — present timing (an independent fps read)
//
// HONEST LIMIT, carried into the record and not just written here: gfxinfo's coverage of a game
// rendering to its OWN surface is partial — a Godot app driving its surface directly can report
// zero profiled frames. That is why Source 1 (the in-engine probe) exists and why the verdict
// module treats the two as corroborating, never one as canonical. Per-stage GPU time (vertex vs
// fragment vs overdraw) is NOT obtainable without vendor tooling and is not claimed anywhere.
//
//   node .playdreams/scripts/device-perf.mjs --package <id> [--serial <s>]
import "./lib/script-run.mjs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveAndroid } from "./android-toolchain.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// ── pure: distribution helpers ───────────────────────────────────────────────

// Nearest-rank percentile over an unsorted array. Returns null for an empty set — an absent
// distribution must never render as 0.
export function percentile(values, p) {
  const v = (values ?? []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const idx = Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1));
  return v[idx];
}

export function distribution(values) {
  const v = (values ?? []).filter(Number.isFinite);
  if (!v.length) return { n: 0 };
  const r = (x) => (x == null ? null : Number(x.toFixed(3)));
  return {
    n: v.length,
    p50: r(percentile(v, 50)),
    p95: r(percentile(v, 95)),
    p99: r(percentile(v, 99)),
    max: r(Math.max(...v)),
    mean: r(v.reduce((a, b) => a + b, 0) / v.length),
  };
}

// ── pure: `dumpsys gfxinfo <pkg> framestats` ─────────────────────────────────

// The PROFILEDATA block is a CSV whose header names the columns; we read BY NAME because the column
// set changes across Android versions (GpuCompleted only exists from API 26+). Rows whose Flags
// column is non-zero are excluded exactly as the platform documents: they are frames the platform
// itself says are not comparable (first-draw, window-layout changes).
export function parseFramestats(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const frames = [];
  let cols = null;
  let excluded = 0;
  for (const line of lines) {
    const t = line.trim();
    if (/^---PROFILEDATA---$/.test(t)) {
      cols = null;
      continue;
    }
    if (/^Flags,/i.test(t)) {
      cols = t.split(",").map((c) => c.trim());
      continue;
    }
    if (!cols || !/^\d/.test(t)) continue;
    const cells = t.split(",");
    if (cells.length < 4) continue;
    const at = (name) => {
      const i = cols.indexOf(name);
      return i >= 0 && cells[i] !== undefined ? Number(cells[i]) : NaN;
    };
    if (at("Flags") !== 0) {
      excluded++;
      continue;
    }
    const start = at("IntendedVsync");
    const completed = at("FrameCompleted");
    const issue = at("IssueDrawCommandsStart");
    const gpu = at("GpuCompleted");
    if (!Number.isFinite(start) || !Number.isFinite(completed) || completed <= start) continue;
    const totalMs = (completed - start) / 1e6;
    const gpuEnd = Number.isFinite(gpu) && gpu > issue ? gpu : completed;
    const gpuMs = Number.isFinite(issue) && gpuEnd > issue ? (gpuEnd - issue) / 1e6 : null;
    frames.push({ totalMs, gpuMs, gpuMeasured: Number.isFinite(gpu) && gpu > issue });
  }
  return {
    frames,
    excluded,
    frameMs: distribution(frames.map((f) => f.totalMs)),
    gpuCompletionMs: distribution(frames.map((f) => f.gpuMs).filter((x) => x != null)),
    gpuColumnPresent: frames.some((f) => f.gpuMeasured),
  };
}

// The human-readable summary gfxinfo prints above the CSV. Independent of framestats: on devices
// where the profiled CSV is empty this can still carry the jank rate.
export function parseGfxinfoSummary(text) {
  const s = String(text ?? "");
  const num = (re) => {
    const m = re.exec(s);
    return m ? Number(m[1]) : null;
  };
  const total = num(/Total frames rendered:\s*(\d+)/i);
  const janky = num(/Janky frames:\s*(\d+)/i);
  return {
    totalFrames: total,
    jankyFrames: janky,
    jankPct: total && janky != null ? Number(((janky / total) * 100).toFixed(2)) : null,
    p50Ms: num(/50th percentile:\s*(\d+)ms/i),
    p90Ms: num(/90th percentile:\s*(\d+)ms/i),
    p95Ms: num(/95th percentile:\s*(\d+)ms/i),
    p99Ms: num(/99th percentile:\s*(\d+)ms/i),
    missedVsync: num(/Number Missed Vsync:\s*(\d+)/i),
  };
}

// ── pure: `dumpsys meminfo <pkg>` ────────────────────────────────────────────

// Peak resident memory, in MB. Modern format prints `TOTAL PSS:` explicitly; older ones only have a
// `TOTAL` row in the table. Returns null when neither is present — never a guessed number.
export function parseMeminfo(text) {
  const s = String(text ?? "");
  const explicit = /TOTAL\s+PSS:\s*(\d+)/i.exec(s);
  const kb = explicit ? Number(explicit[1]) : Number(/^\s*TOTAL\s+(\d+)/im.exec(s)?.[1] ?? NaN);
  const rssKb = Number(/TOTAL\s+RSS:\s*(\d+)/i.exec(s)?.[1] ?? NaN);
  return {
    totalPssMb: Number.isFinite(kb) ? Number((kb / 1024).toFixed(2)) : null,
    totalRssMb: Number.isFinite(rssKb) ? Number((rssKb / 1024).toFixed(2)) : null,
  };
}

// ── pure: `dumpsys SurfaceFlinger --latency <layer>` ─────────────────────────

// First line is the refresh period in ns; each following row is three ns timestamps
// (desired-present, actual-present, frame-ready). Rows carrying the platform's "pending" sentinel
// (INT64_MAX) or a zero are dropped. Present INTERVALS give an fps read that owes nothing to the
// engine's own frame counter.
const PENDING = 2 ** 63; // INT64_MAX as a double, the value Number() gives for the printed sentinel
export function parseSurfaceFlingerLatency(text) {
  const rows = String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!rows.length) return { refreshHz: null, presentedFps: null, intervalMs: { n: 0 } };
  const refreshNs = Number(rows[0]);
  const present = [];
  for (const r of rows.slice(1)) {
    const cells = r.split(/\s+/).map(Number);
    if (cells.length < 3 || cells.some((c) => !Number.isFinite(c))) continue;
    const actual = cells[1];
    if (!actual || actual >= PENDING) continue;
    present.push(actual);
  }
  present.sort((a, b) => a - b);
  const intervals = [];
  for (let i = 1; i < present.length; i++) intervals.push((present[i] - present[i - 1]) / 1e6);
  const d = distribution(intervals);
  return {
    refreshHz:
      Number.isFinite(refreshNs) && refreshNs > 0 ? Number((1e9 / refreshNs).toFixed(2)) : null,
    intervalMs: d,
    presentedFps: d.n && d.mean > 0 ? Number((1000 / d.mean).toFixed(2)) : null,
  };
}

// ── impure: the collector (injectable runner — no test spawns adb) ───────────

export function collectOsPerf({ pkg, serial, adb = "adb", run = defaultRun } = {}) {
  if (!pkg) throw new TypeError("collectOsPerf: pkg is required");
  const A = (args) => run(adb, serial ? ["-s", serial, ...args] : args);
  const gfx = A(["shell", "dumpsys", "gfxinfo", pkg, "framestats"]).stdout ?? "";
  const mem = A(["shell", "dumpsys", "meminfo", pkg]).stdout ?? "";
  const sf = A(["shell", "dumpsys", "SurfaceFlinger", "--latency"]).stdout ?? "";
  const framestats = parseFramestats(gfx);
  return {
    source: "os",
    tool: "adb dumpsys",
    framestats,
    summary: parseGfxinfoSummary(gfx),
    memory: parseMeminfo(mem),
    present: parseSurfaceFlingerLatency(sf),
    // Stated, not implied: an empty profiled set is the documented partial-coverage case, not a
    // fast game. The verdict module must not read it as "no jank".
    coverage: framestats.frames.length
      ? "profiled"
      : "none — gfxinfo profiled no frames for this package (a surface it does not own)",
  };
}

function defaultRun(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "" };
}

export function adbPathFor(env = process.env) {
  const sdk = resolveAndroid(env)?.sdk;
  return sdk
    ? path.join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb")
    : "adb";
}

// CLI — a diagnostic read, never a verdict (device-perf-verdict.mjs decides).
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  loadEnvOrExit(repoRoot);
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const pkg = flag("package");
  if (!pkg) {
    console.error("usage: device-perf.mjs --package <id> [--serial <s>]");
    process.exit(2);
  }
  console.log(
    JSON.stringify(collectOsPerf({ pkg, serial: flag("serial"), adb: adbPathFor() }), null, 2),
  );
}
