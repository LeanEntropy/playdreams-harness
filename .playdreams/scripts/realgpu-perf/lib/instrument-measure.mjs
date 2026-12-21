// biome-ignore-all lint/security/noGlobalEval: evaluates the project's own config expressions inside the game page (Playwright test tooling)
// biome-ignore-all lint/complexity/noCommaOperator: (0, eval) is the indirect-eval idiom (global scope in the page)
// In-page measurement, run via page.evaluate (serialised with Function.prototype.toString, so
// neither function may reference anything outside its own body). Split from instrument.mjs.

/** Read the adapter from the game's own context. spec: { rendererExpr?, canvasSelector? } */
export function readAdapter(spec) {
  const M = window.__rgpg;
  let gl = null;
  let source = "none";
  try {
    if (spec?.rendererExpr) {
      gl = (0, eval)(spec.rendererExpr);
      if (gl) source = "renderer-expr";
    }
  } catch (_) {}
  if (!gl && spec && spec.canvasSelector) {
    const el = document.querySelector(spec.canvasSelector);
    const hit = M?.contexts.find((x) => x.canvas === el);
    if (hit) {
      gl = hit.gl;
      source = "game-canvas";
    }
  }
  if (!gl && M && M.contexts.length) {
    const live = M.contexts.filter((x) => x.canvas.isConnected !== false);
    const pick = (live.length ? live : M.contexts)
      .slice()
      .sort((a, b) => b.canvas.width * b.canvas.height - a.canvas.width * a.canvas.height)[0];
    gl = pick.gl;
    source = "game-canvas";
  }
  let throwaway = false;
  if (!gl) {
    const c = document.createElement("canvas");
    gl = c.getContext("webgl2") || c.getContext("webgl");
    source = "throwaway";
    throwaway = true;
  }
  if (!gl) return { renderer: "", vendor: "", source: "none", verified: false };
  const e = gl.getExtension("WEBGL_debug_renderer_info");
  const out = {
    renderer: String(gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
    vendor: String(gl.getParameter(e ? e.UNMASKED_VENDOR_WEBGL : gl.VENDOR)),
    source,
    verified: !throwaway,
    webgl:
      typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext ? 2 : 1,
    contextLost: gl.isContextLost(),
    drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    dpr: window.devicePixelRatio,
    inner: [window.innerWidth, window.innerHeight],
    timerExt: !!gl.getExtension("EXT_disjoint_timer_query_webgl2"),
  };
  if (!throwaway && M) {
    M.gl = gl;
    M.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  }
  return out;
}

/**
 * Measure one window. opts: { ms, hitchMs, stride, controlEvery, infoExpr, driveExpr, untimed }
 *   driveExpr: function body (args t seconds, dt ms) called once per frame from the measuring rAF loop,
 *              for games whose deterministic test mode does not run its own loop. It is timed and queried
 *              exactly like a game rAF callback.
 *   untimed:   drive (or just wait) for ms without measuring: the warm-up.
 * Returns raw per-frame arrays; statistics are computed in Node (analyze.mjs).
 */
export async function measureWindow(opts) {
  const M = window.__rgpg;
  if (!M) throw new Error("instrumentation missing: addInitScript(install) before navigation");
  const info = () => {
    try {
      const i = opts.infoExpr ? (0, eval)(opts.infoExpr) : null;
      return i
        ? [
            i.programs ? i.programs.length : null,
            i.memory ? i.memory.textures : null,
            i.memory ? i.memory.geometries : null,
          ]
        : [null, null, null];
    } catch (_) {
      return [null, null, null];
    }
  };
  const drive = opts.driveExpr ? new Function("t", "dt", opts.driveExpr) : null;
  if (opts.untimed) {
    const next0 = () => new Promise((r) => M.raf(r));
    const t0 = await next0();
    let prev0 = t0;
    for (let now = t0; now - t0 < opts.ms; now = await next0()) {
      if (drive) drive((now - t0) / 1000, now - prev0);
      prev0 = now;
    }
    return { untimed: true, elapsedMs: prev0 - t0 };
  }
  M.stride = opts.stride || 1;
  M.controlEvery = opts.controlEvery === undefined ? 8 : opts.controlEvery;
  M.frames = new Map();
  M.pending = [];
  M.status = { submitted: 0, resolved: 0, disjoint: 0, skipped: 0, busy: 0, controls: 0 };
  const gl = M.gl,
    ext = M.ext;
  const next = () => new Promise((r) => M.raf(r));
  const done = [];
  const resolve = () => {
    if (!gl || !ext) return;
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      // Every in-flight result is unreliable. Mark, never substitute.
      for (const p of M.pending) p.f.invalid = true;
      M.status.disjoint++;
    }
    while (M.pending.length && gl.getQueryParameter(M.pending[0].q, gl.QUERY_RESULT_AVAILABLE)) {
      const p = M.pending.shift();
      const ms = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(p.q);
      if (p.control) {
        p.f.control = ms;
        continue;
      }
      p.f.gpu += ms;
      p.f.resolved++;
      M.status.resolved++;
      if (p.f.resolved === p.f.queries) done.push(p.f);
    }
  };
  const intervals = [],
    cpu = [],
    draws = [],
    tris = [],
    hitches = [];
  const snap = () => ({ ...M.c, info: info() });
  M.measuring = true;
  let last = await next();
  const start = last;
  console.timeStamp(`perfsync:${performance.now().toFixed(3)}`);
  const windowFrom = performance.now();
  let prev = snap();
  let prevTs = last;
  while (last - start < opts.ms) {
    const now = await next();
    if (drive) {
      const cur = M.beginCb(now);
      try {
        drive((now - start) / 1000, now - last);
      } finally {
        M.endCb(cur);
      }
    }
    const interval = Math.round((now - last) * 1e6) / 1e6;
    const cur = snap();
    const d = {
      draws: cur.draws - prev.draws,
      tris: cur.tris - prev.tris,
      programs: cur.programs - prev.programs,
      shaders: cur.shaders - prev.shaders,
      texUploads: cur.texUploads - prev.texUploads,
      bufUploads: cur.bufUploads - prev.bufUploads,
      bufBytes: cur.bufBytes - prev.bufBytes,
      infoPrograms: cur.info[0] != null && prev.info[0] != null ? cur.info[0] - prev.info[0] : null,
      infoTextures: cur.info[1] != null && prev.info[1] != null ? cur.info[1] - prev.info[1] : null,
      infoGeometries:
        cur.info[2] != null && prev.info[2] != null ? cur.info[2] - prev.info[2] : null,
    };
    const fr = M.frames.get(last);
    intervals.push(interval);
    cpu.push(fr ? fr.cpu : null);
    draws.push(d.draws);
    tris.push(d.tris);
    if (interval > opts.hitchMs) {
      const lt = M.longtasks
        .filter((t) => t.startTime < now && t.startTime + t.duration > prevTs)
        .map((t) => Math.round(t.duration));
      const lf = M.loaf
        .filter((t) => t.startTime < now && t.startTime + t.duration > prevTs)
        .map((t) => Math.round(t.duration));
      hitches.push({
        frame: intervals.length - 1,
        atMs: Math.round(now - start),
        ms: interval,
        gameCpuMs: fr ? Math.round(fr.cpu * 100) / 100 : null,
        ...d,
        longTasks: lt,
        loaf: lf,
      });
    }
    prev = cur;
    prevTs = now;
    last = now;
    resolve();
  }
  M.measuring = false;
  const windowTo = performance.now();
  console.timeStamp(`perfsync:${windowTo.toFixed(3)}`);
  for (let i = 0; i < 20 && M.pending.length; i++) {
    await next();
    resolve();
  }
  const unresolved = M.pending.filter((p) => !p.control).length;
  for (const p of M.pending) gl?.deleteQuery(p.q);
  M.pending = [];
  const frames = [...M.frames.values()];
  return {
    elapsedMs: last - start,
    windowFrom,
    windowTo,
    intervals,
    cpu,
    draws,
    tris,
    hitches,
    gpu: done
      .filter((f) => !f.invalid)
      .sort((a, b) => a.index - b.index)
      .map((f) => Math.round(f.gpu * 1000) / 1000),
    controls: frames
      .filter((f) => typeof f.control === "number" && !f.invalid)
      .map((f) => Math.round(f.control * 1000) / 1000),
    gpuStatus: {
      available: !!(gl && ext),
      ...M.status,
      unresolved,
      framesWithQueries: frames.filter((f) => f.queries > 0).length,
      invalidFrames: frames.filter((f) => f.invalid).length,
    },
    loafSupported: M.loafSupported,
  };
}
