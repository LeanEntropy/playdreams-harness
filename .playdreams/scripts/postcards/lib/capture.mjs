// biome-ignore-all lint/security/noGlobalEval: evaluates the project's own config expressions inside the game page (Playwright test tooling)
// biome-ignore-all lint/complexity/noCommaOperator: (0, eval) is the indirect-eval idiom (global scope in the page)
// Shared browser side of sample.mjs and replay.mjs: config, launch on the real GPU, the hook interface,
// and posing one shot through the game's own movement rules.
import fs from "node:fs";
import path from "node:path";
import { freezeViteClient } from "../../realgpu-perf/lib/devserver.mjs";
import { checkAdapter, launchChrome, loadChromium } from "../../realgpu-perf/lib/launch.mjs";
import { validateStrata } from "./plan.mjs";

export const DEFAULTS = {
  projectDir: ".",
  readyExpr: "!!window.__GAME_TEST__",
  readyTimeoutMs: 90_000,
  hooksExpr: "window.__POSTCARD__ || window.__GAME_TEST__",
  hookScript: null,
  setupArgs: null,
  expectAdapter: ".",
  tierFlags: ["--force_high_performance_gpu"],
  window: { width: 1920, height: 1080 },
  freezeDevServer: false,
  settleMs: 1250,
  attempts: 32,
  candidateDims: 4,
  time: { dayStart: 6, dayHours: 12, nightShare: 0.25, shuffle: 7 },
  probes: [],
  flags: { tile: 32, flatStdMax: 2, flatShareMax: 0.25, stipple: {} },
  gate: { median: null, min: null, overfitGap: 1.0, worstN: 5, anchorTol: 1.5 },
  sets: { fixed: [], heldout: { count: null } },
  outDir: "postcards",
  lock: { path: null, take: true, maxWaitMin: 20 },
};

export function loadConfig(file) {
  const abs = path.resolve(file);
  const dir = path.dirname(abs);
  const raw = JSON.parse(fs.readFileSync(abs, "utf8"));
  const cfg = { ...DEFAULTS, ...raw };
  for (const k of ["flags", "gate", "lock", "sets"]) cfg[k] = { ...DEFAULTS[k], ...(raw[k] ?? {}) };
  cfg.configDir = dir;
  cfg.projectDir = path.resolve(dir, cfg.projectDir);
  cfg.outDir = path.resolve(dir, cfg.outDir);
  if (cfg.hookScript) cfg.hookScript = path.resolve(dir, cfg.hookScript);
  if (!cfg.url) throw new Error(`${file}: "url" is required`);
  const errs = validateStrata(cfg);
  if (errs.length) throw new Error(errs.join("\n"));
  return cfg;
}

/** Launch headed Chrome on the real GPU, open the game, install the hook script, check the hook interface. */
export async function openGame(cfg, log = console.log) {
  const { chromium } = await loadChromium(cfg.projectDir);
  const tier = { name: "postcard", flags: cfg.tierFlags, expect: cfg.expectAdapter };
  const { context, profile, options } = await launchChrome(chromium, {
    tier,
    window: cfg.window,
    tag: "postcard",
  });
  const page = context.pages()[0] ?? (await context.newPage());
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
  const build = cfg.freezeDevServer
    ? await freezeViteClient(page)
    : (cfg.buildLabel ?? "as served by url");
  await page.goto(cfg.url, { waitUntil: "load", timeout: 120_000 });
  await page.waitForFunction(cfg.readyExpr, null, { timeout: cfg.readyTimeoutMs });
  if (cfg.hookScript) await page.addScriptTag({ content: fs.readFileSync(cfg.hookScript, "utf8") });
  const adapter = await page.evaluate(
    ({ rendererExpr }) => {
      let gl = null;
      let source = "throwaway";
      try {
        if (rendererExpr) gl = (0, eval)(rendererExpr);
        if (gl) source = "renderer-expr";
      } catch (_) {}
      if (!gl) {
        const cs = [...document.querySelectorAll("canvas")].sort(
          (a, b) => b.width * b.height - a.width * a.height,
        );
        for (const c of cs) {
          // getContext returns the EXISTING context of the same type; it never creates a second one on a used canvas.
          const g = c.getContext("webgl2") || c.getContext("webgl");
          if (g) {
            gl = g;
            source = "game-canvas";
            break;
          }
        }
      }
      if (!gl) return { renderer: "", source: "none", verified: false };
      const e = gl.getExtension("WEBGL_debug_renderer_info");
      return {
        renderer: String(gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
        source,
        verified: source !== "throwaway",
      };
    },
    { rendererExpr: cfg.rendererExpr },
  );
  const check = checkAdapter(adapter, tier);
  if (!check.ok) {
    await context.close().catch(() => {});
    throw new Error(
      `GPU assert failed (captures must come from the real GPU): ${check.reasons.join("; ")}`,
    );
  }
  const hooks = await page.evaluate((expr) => {
    const H = (0, eval)(expr);
    return H ? Object.keys(H).filter((k) => typeof H[k] === "function") : [];
  }, cfg.hooksExpr);
  const missing = ["samplePose", "advanceTime"].filter((k) => !hooks.includes(k));
  if (missing.length) {
    await context.close().catch(() => {});
    throw new Error(
      `hook interface incomplete (${cfg.hooksExpr}): missing ${missing.join(", ")}. Required: samplePose(req) -> {ok, pose|reason}, advanceTime(ms); optional: setup(args), setTime(h), setCamera(yaw,pitch,dist), validate(), state(), probes.`,
    );
  }
  const place = hooks.includes("setup")
    ? await page.evaluate(({ expr, args }) => (0, eval)(expr).setup(args), {
        expr: cfg.hooksExpr,
        args: cfg.setupArgs,
      })
    : null;
  const initialState = await page.evaluate((expr) => {
    const H = (0, eval)(expr);
    try {
      return H.state
        ? JSON.stringify(H.state())
        : (window.__GAME_TEST__?.renderGameToText?.() ?? "");
    } catch (e) {
      return `state-error: ${e}`;
    }
  }, cfg.hooksExpr);
  log(
    `adapter "${adapter.renderer}" (${adapter.source}); hooks: ${hooks.join(", ")}; build: ${build}`,
  );
  return {
    context,
    profile,
    page,
    adapter,
    hooks,
    place,
    initialState,
    build,
    windowMode: options.windowMode,
    errors,
  };
}

/**
 * Pose one planned shot: try candidates in order (or only `onlyAttempt`), each validated by the game's movement
 * rules. Returns { ok, attempt, pose, probes, state, rejected[] }.
 */
export async function poseShot(page, cfg, shot, place, { onlyAttempt = null } = {}) {
  const rejected = [];
  const list =
    onlyAttempt == null ? shot.candidates : shot.candidates.filter((c) => c.i === onlyAttempt);
  for (const c of list) {
    const r = await page.evaluate(
      async ({ expr, shot, c, place, settleMs, probes }) => {
        const H = (0, eval)(expr);
        let res;
        try {
          res = await H.samplePose({
            seed: shot.seed,
            stratum: shot.stratum,
            params: shot.params,
            attempt: c.i,
            u: c.u,
            camera: shot.camera,
            hour: shot.hour,
            place,
          });
        } catch (e) {
          return { ok: false, reason: `samplePose threw: ${String(e).slice(0, 120)}` };
        }
        if (!res?.ok) return { ok: false, reason: res?.reason || "invalid" };
        if (shot.hour != null && H.setTime) await H.setTime(shot.hour);
        if (H.setCamera)
          await H.setCamera(shot.camera.yaw, shot.camera.pitch, shot.camera.distance);
        await H.advanceTime(settleMs);
        if (H.validate) {
          const v = await H.validate();
          if (!v?.ok) return { ok: false, reason: `after-settle: ${v?.reason || "invalid"}` };
        }
        const pr = {};
        for (const p of probes) {
          try {
            pr[p] = H[p] ? await H[p]() : { unavailable: true };
          } catch (e) {
            pr[p] = { error: String(e).slice(0, 120) };
          }
        }
        let state = null;
        try {
          state = H.state ? H.state() : JSON.parse(window.__GAME_TEST__.renderGameToText());
        } catch (_) {}
        return { ok: true, pose: res.pose ?? null, probes: pr, state };
      },
      {
        expr: cfg.hooksExpr,
        shot: {
          seed: shot.seed,
          stratum: shot.stratum,
          params: shot.params,
          camera: shot.camera,
          hour: shot.hour,
        },
        c,
        place,
        settleMs: cfg.settleMs,
        probes: cfg.probes,
      },
    );
    if (r.ok)
      return { ok: true, attempt: c, pose: r.pose, probes: r.probes, state: r.state, rejected };
    rejected.push({ attempt: c.i, reason: r.reason });
  }
  return { ok: false, rejected };
}
