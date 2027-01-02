// Pure analysis: percentiles, hitch causes, the vsync-interval trap, budgets. No I/O, no browser.

/** Nearest rank on an ascending copy. */
export function pct(values, q) {
  const s = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}

export const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

export function summarize(values) {
  const s = (values ?? []).filter((v) => Number.isFinite(v));
  if (!s.length) return { n: 0, p50: null, p95: null, p99: null, max: null, mean: null };
  return {
    n: s.length,
    p50: r2(pct(s, 0.5)),
    p95: r2(pct(s, 0.95)),
    p99: r2(pct(s, 0.99)),
    max: r2(Math.max(...s)),
    mean: r2(s.reduce((a, b) => a + b, 0) / s.length),
  };
}

/** The display refresh interval, estimated as the median rAF interval (or presented interval). */
export function refreshInterval(intervals) {
  const m = pct(intervals ?? [], 0.5);
  if (m == null) return null;
  // snap to a common refresh rate when close
  for (const hz of [360, 240, 165, 144, 120, 90, 75, 60, 50, 48, 30])
    if (Math.abs(m - 1000 / hz) < 0.35) return r2(1000 / hz);
  return r2(m);
}

/** Most likely cause of a hitch from the counter deltas recorded in the frame. */
export function hitchCause(h) {
  if ((h.programs ?? 0) > 0 || (h.infoPrograms ?? 0) > 0 || (h.shaders ?? 0) > 0)
    return "shader compile/link";
  if ((h.texUploads ?? 0) > 0 || (h.infoTextures ?? 0) > 0) return "texture upload";
  if ((h.infoGeometries ?? 0) > 0 || (h.bufBytes ?? 0) > 256 * 1024)
    return "geometry/buffer upload";
  if ((h.longTasks?.length ?? 0) > 0 || (h.loaf?.length ?? 0) > 0) return "long main-thread task";
  if (h.gameCpuMs != null && h.gameCpuMs > h.ms * 0.5) return "game CPU (rAF callback)";
  return "unknown (GPU, compositor or OS wait; take a trace)";
}

/**
 * The "GPU time equals the frame interval" trap. A GPU p95 that sits on the refresh interval (or a multiple)
 * while frame p95 sits there too is a CLUE that the timer spans a present/vsync wait, not proof.
 * Returns { flag, verdict, message, confirm[] }.
 *   verdict: "none" | "clue" | "artifact-likely" | "real-cost-possible"
 */
export function vsyncTrap({ gpuP95, frameP95, refreshMs, controlP95 = null, tolMs }) {
  if (gpuP95 == null || frameP95 == null || refreshMs == null)
    return { flag: false, verdict: "none" };
  const tol = tolMs ?? Math.max(0.5, refreshMs * 0.03);
  const k = Math.max(1, Math.round(gpuP95 / refreshMs));
  const gpuOnInterval = Math.abs(gpuP95 - k * refreshMs) <= tol;
  const frameOnInterval =
    Math.abs(frameP95 - Math.max(1, Math.round(frameP95 / refreshMs)) * refreshMs) <= tol;
  if (!(gpuOnInterval && frameOnInterval)) return { flag: false, verdict: "none" };
  const confirm = [
    "Query-ordering check: compare the empty adjacent control queries (controlP95). Near 0 ms means the timer brackets only work; several ms means it is counting waits.",
    "Lighter-scene check: rerun the same view at a lower quality tier or render scale. Real GPU cost drops; an artifact stays pinned to the interval.",
    "Check that frame p95 rises or frames over 50 ms appear before optimising anything: if pacing holds, the GPU reading is not a player-visible problem.",
  ];
  let verdict = "clue";
  if (controlP95 != null && controlP95 > Math.max(1, tol)) verdict = "artifact-likely";
  else if (controlP95 != null && controlP95 <= 0.25) verdict = "real-cost-possible";
  const msg =
    `GPU p95 ${gpuP95} ms equals ${k > 1 ? `${k}x ` : ""}the refresh interval (${refreshMs} ms) while frame p95 is ${frameP95} ms: ` +
    (verdict === "artifact-likely"
      ? `likely a timing artifact (empty control queries read ${controlP95} ms with no draws). Do not optimise against it.`
      : verdict === "real-cost-possible"
        ? "control queries read ~0 ms, so the cost may be real: confirm with the lighter-scene check before optimising."
        : "a clue to a vsync/present artifact, not proof. Run the confirming checks before spending time on it.");
  return { flag: true, verdict, message: msg, confirm };
}

/** All views' frame p95 pinned to the refresh interval: the cap, not headroom. */
export function vsyncCapped(viewP95s, refreshMs, tol = 0.25) {
  const v = viewP95s.filter((x) => x != null);
  if (v.length < 2 || refreshMs == null) return false;
  return v.every((x) => Math.abs(x - refreshMs) <= tol);
}

/** Statistics for one measured window (raw = measureWindow() output). */
export function windowStats(raw, { hitchMs = 50 } = {}) {
  const frame = summarize(raw.intervals);
  const refreshMs = refreshInterval(raw.intervals);
  const gpu = raw.gpuStatus?.available
    ? summarize(raw.gpu)
    : { n: 0, p50: null, p95: null, p99: null, max: null, mean: null };
  const control = summarize(raw.controls ?? []);
  const coverage = raw.gpuStatus?.framesWithQueries
    ? r2((raw.gpu?.length ?? 0) / raw.gpuStatus.framesWithQueries)
    : null;
  const timing = !raw.gpuStatus?.available
    ? "unavailable (no EXT_disjoint_timer_query_webgl2 on the game context)"
    : gpu.n === 0
      ? "unavailable (no query resolved)"
      : coverage != null && coverage < 0.9
        ? `partial (${Math.round(coverage * 100)}% of queried frames resolved)`
        : "ok";
  const hitches = (raw.hitches ?? []).map((h) => ({ ...h, cause: hitchCause(h) }));
  const trap = vsyncTrap({
    gpuP95: gpu.p95,
    frameP95: frame.p95,
    refreshMs,
    controlP95: control.n ? control.p95 : null,
  });
  const gameFrames = (raw.cpu ?? []).filter((v) => v != null).length;
  const drawn = (raw.draws ?? []).some((d) => d > 0);
  return {
    // Nothing rendered: an idle page measures the browser, not the game (e.g. a test mode that does not run its own loop).
    noGameFrames: gameFrames === 0 && !drawn,
    elapsedMs: r2(raw.elapsedMs),
    frames: frame.n,
    refreshMs,
    raf: frame,
    over50: (raw.intervals ?? []).filter((v) => v > hitchMs).length,
    gameCpu: summarize((raw.cpu ?? []).filter((v) => v != null)),
    gpu: { ...gpu, timing, coverage, status: raw.gpuStatus },
    control: control.n ? control : null,
    draws: summarize(raw.draws),
    tris: summarize(raw.tris),
    hitches,
    vsyncTrap: trap,
  };
}

/**
 * Check a window's stats against budgets. Budget keys (all optional; only those present are checked):
 *   rafP95Ms rafP99Ms over50Count gpuP95Ms drawsMax trisMax presentedP95Ms presentedP99Ms gameCpuP95Ms
 * A budgeted metric with no data is "unavailable" (a pending reason), never a silent pass.
 */
export function checkBudgets(stats, budgets = {}) {
  const fail = [];
  const unavailable = [];
  const get = {
    rafP95Ms: () => stats.raf?.p95,
    rafP99Ms: () => stats.raf?.p99,
    over50Count: () => stats.over50,
    gpuP95Ms: () => stats.gpu?.p95,
    drawsMax: () => stats.draws?.max,
    trisMax: () => stats.tris?.max,
    presentedP95Ms: () => stats.presented?.p95,
    presentedP99Ms: () => stats.presented?.p99,
    gameCpuP95Ms: () => stats.gameCpu?.p95,
  };
  for (const [k, limit] of Object.entries(budgets)) {
    if (!(k in get) || limit == null) continue;
    const v = get[k]();
    if (v == null) unavailable.push(k);
    else if (v > limit) fail.push({ metric: k, value: v, limit });
  }
  return { pass: fail.length === 0, fail, unavailable };
}
