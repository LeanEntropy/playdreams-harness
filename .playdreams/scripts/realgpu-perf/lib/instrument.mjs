// In-page instrumentation. install() runs via addInitScript BEFORE any page script; readAdapter() and
// measureWindow() run via page.evaluate. All three are serialised with Function.prototype.toString,
// so they must not reference anything outside their own bodies.
//
// Engine-agnostic: GPU time comes from EXT_disjoint_timer_query_webgl2 queries wrapped around the
// game's own requestAnimationFrame callbacks (so a query never spans the present / vsync wait),
// resolved strictly in FIFO order (a missing result is never replaced by a later one).

/* eslint-disable no-undef */
export function install(opts) {
  if (window.__rgpg) return;
  const M = {
    opts: opts || {},
    contexts: [],
    c: { programs: 0, shaders: 0, texUploads: 0, bufUploads: 0, bufBytes: 0, draws: 0, tris: 0 },
    longtasks: [],
    loaf: [],
    loafSupported: false,
    measuring: false,
    gl: null,
    ext: null,
    pending: [],
    frames: new Map(),
    stride: 1,
    controlEvery: 8,
    status: { submitted: 0, resolved: 0, disjoint: 0, skipped: 0, busy: 0, controls: 0 },
  };
  window.__rgpg = M;
  const gc = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    const ctx = gc.call(this, type, attrs);
    if (
      ctx &&
      /^(webgl2|webgl|experimental-webgl)$/.test(type) &&
      !M.contexts.some((x) => x.gl === ctx)
    )
      M.contexts.push({ canvas: this, gl: ctx, type });
    return ctx;
  };
  const tri = (mode, count, inst) =>
    mode === 4 ? (count / 3) * inst : mode === 5 || mode === 6 ? Math.max(0, count - 2) * inst : 0;
  const wrap = (P, name, f) => {
    const o = P[name];
    if (typeof o !== "function") return;
    P[name] = function (...a) {
      f(a);
      return o.apply(this, a);
    };
  };
  for (const P of [
    window.WebGL2RenderingContext && WebGL2RenderingContext.prototype,
    window.WebGLRenderingContext && WebGLRenderingContext.prototype,
  ]) {
    if (!P) continue;
    wrap(P, "linkProgram", () => M.c.programs++);
    wrap(P, "compileShader", () => M.c.shaders++);
    for (const n of [
      "texImage2D",
      "texSubImage2D",
      "texImage3D",
      "texSubImage3D",
      "texStorage2D",
      "texStorage3D",
      "compressedTexImage2D",
      "compressedTexSubImage2D",
    ])
      wrap(P, n, () => M.c.texUploads++);
    for (const n of ["bufferData", "bufferSubData"])
      wrap(P, n, (a) => {
        M.c.bufUploads++;
        const d = n === "bufferData" ? a[1] : a[2];
        if (d && typeof d.byteLength === "number") M.c.bufBytes += d.byteLength;
        else if (typeof d === "number") M.c.bufBytes += d;
      });
    if (M.opts.drawWrap !== false) {
      wrap(P, "drawArrays", (a) => {
        M.c.draws++;
        M.c.tris += tri(a[0], a[2], 1);
      });
      wrap(P, "drawElements", (a) => {
        M.c.draws++;
        M.c.tris += tri(a[0], a[1], 1);
      });
      wrap(P, "drawArraysInstanced", (a) => {
        M.c.draws++;
        M.c.tris += tri(a[0], a[2], a[3]);
      });
      wrap(P, "drawElementsInstanced", (a) => {
        M.c.draws++;
        M.c.tris += tri(a[0], a[1], a[4]);
      });
      wrap(P, "drawRangeElements", (a) => {
        M.c.draws++;
        M.c.tris += tri(a[0], a[4], 1);
      });
    }
  }
  const types =
    (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes) || [];
  M.loafSupported = types.includes("long-animation-frame");
  const watch = (type, fn) => {
    if (!types.includes(type)) return;
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) fn(e);
      }).observe({ type, buffered: true });
    } catch (_) {}
  };
  watch("longtask", (e) => M.longtasks.push({ startTime: e.startTime, duration: e.duration }));
  watch("long-animation-frame", (e) =>
    M.loaf.push({
      startTime: e.startTime,
      duration: e.duration,
      blockingDuration: e.blockingDuration,
    }),
  );

  // Wrap the game's rAF callbacks: one timer query per callback, grouped by frame timestamp.
  const raf = window.requestAnimationFrame.bind(window);
  M.raf = raf; // the measuring loop uses the unwrapped rAF
  let frameIndex = 0;
  let lastTs = -1;
  M.beginCb = (ts) => {
    let f = M.frames.get(ts);
    if (!f) {
      if (ts !== lastTs) {
        frameIndex++;
        lastTs = ts;
      }
      f = {
        ts,
        index: frameIndex,
        cpu: 0,
        queries: 0,
        resolved: 0,
        gpu: 0,
        invalid: false,
        skipped: false,
      };
      M.frames.set(ts, f);
    }
    const cur = { f, t0: performance.now(), q: null };
    const gl = M.gl,
      ext = M.ext;
    if (gl && ext && f.index % M.stride === 0) {
      const pendingFrames = new Set(M.pending.map((p) => p.f)).size;
      if (pendingFrames > 4) {
        f.skipped = true;
        M.status.skipped++;
      } else if (gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) {
        M.status.busy++;
        f.skipped = true;
      } else {
        cur.q = gl.createQuery();
        gl.beginQuery(ext.TIME_ELAPSED_EXT, cur.q);
        f.queries++;
        M.status.submitted++;
      }
    }
    return cur;
  };
  M.endCb = (cur) => {
    const gl = M.gl,
      ext = M.ext;
    cur.f.cpu += performance.now() - cur.t0;
    if (cur.q) {
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      M.pending.push({ f: cur.f, q: cur.q });
      if (M.controlEvery && cur.f.index % M.controlEvery === 0 && cur.f.control === undefined) {
        // Empty adjacent query: no draws. A reading of several ms means the timer is counting waits, not work.
        const c = gl.createQuery();
        gl.beginQuery(ext.TIME_ELAPSED_EXT, c);
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        cur.f.control = null;
        M.pending.push({ f: cur.f, q: c, control: true });
        M.status.controls++;
      }
    }
  };
  window.requestAnimationFrame = (cb) =>
    raf((ts) => {
      if (!M.measuring) return cb(ts);
      const cur = M.beginCb(ts);
      try {
        return cb(ts);
      } finally {
        M.endCb(cur);
      }
    });
}

export { measureWindow, readAdapter } from "./instrument-measure.mjs";
