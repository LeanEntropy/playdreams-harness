// The web-smoke passes (A3 split from run-web-smoke.mjs): the pure verdict
// cores (frameProgressed / shouldRunTouchPass / touchCounter / touchVerdict)
// and the Playwright pass runners (desktop / mobile / touch / fps sampling).
// run-web-smoke.mjs orchestrates; this module decides.
import { readAdapter } from "./lib/web-adapter.mjs";
import { launchGameTestPage, MOBILE_VIEWPORT } from "./web-run-util.mjs";

// Pure: did the game actually advance? Prefer the numeric `frame` counter the
// contract requires; fall back to "the snapshot changed at all" if `frame` isn't
// numeric (still catches a fully-frozen game).
export function frameProgressed(before, after) {
  if (!before || !after) return false;
  const a = Number(before.frame),
    b = Number(after.frame);
  if (Number.isFinite(a) && Number.isFinite(b)) return b > a;
  return JSON.stringify(before) !== JSON.stringify(after);
}

// Advisory wall-clock FPS sample over ~1s of rAF (B2). Headless-chromium fps
// is an approximation of real hardware — treat it as a regression signal, not
// a device benchmark. Never affects the smoke verdict.
export async function sampleFps(page, ms = 1000) {
  try {
    return await page.evaluate(
      (dur) =>
        new Promise((res) => {
          let frames = 0;
          const start = performance.now();
          const tick = () => {
            frames++;
            const elapsed = performance.now() - start;
            if (elapsed < dur) requestAnimationFrame(tick);
            else
              res({ fps: Math.round((frames * 1000) / elapsed), sampledMs: Math.round(elapsed) });
          };
          requestAnimationFrame(tick);
        }),
      ms,
    );
  } catch {
    return null; // advisory — a sampling failure is never a smoke failure
  }
}

export async function runDesktopPass(playwright, url) {
  const gp = await launchGameTestPage({ playwright, url });
  try {
    if (!gp.hasGameTest) {
      return {
        ok: false,
        reason: "window.__GAME_TEST__ never appeared",
        consoleErrors: gp.consoleErrors,
        pageErrors: gp.pageErrors,
      };
    }
    const before = await gp.renderGameToText();
    await gp.advanceTime(2000);
    const after = await gp.renderGameToText();
    const adapter = await readAdapter(gp.page);
    const sampled = await sampleFps(gp.page);
    // Under a software rasteriser the number measures the CPU, not a GPU: keep it, but marked.
    const perf = sampled && adapter.software !== false ? { ...sampled, notPerf: true } : sampled;
    const gameErrors = await gp.getErrors();
    const progressed = frameProgressed(before, after);
    const clean =
      gp.consoleErrors.length === 0 && gp.pageErrors.length === 0 && gameErrors.length === 0;
    return {
      ok: progressed && clean,
      progressed,
      frameBefore: before?.frame,
      frameAfter: after?.frame,
      perf,
      adapter,
      consoleErrors: gp.consoleErrors,
      pageErrors: gp.pageErrors,
      gameErrors,
    };
  } finally {
    await gp.close();
  }
}

// ── touch/input matrix (B3) ──────────────────────────────────────────────────
// Runs only when the project declares a mobile target (scope-state.targets ∋
// android|ios) or --touch forces it — no new ceremony for web-only projects.
export function shouldRunTouchPass({ targets = [], force = false } = {}) {
  return force || targets.includes("android") || targets.includes("ios");
}

// OPTIONAL double-fire counter convention: a snapshot exposing a numeric
// `input.taps` (or top-level `taps`) lets the pass assert one physical tap
// counts EXACTLY once (2 = the touch + emulated-mouse double-fire that ships
// to the APK unseen). Without the counter the pass still asserts a clean run.
export function touchCounter(snap) {
  const v = snap?.input?.taps ?? snap?.taps;
  return Number.isFinite(Number(v)) ? Number(v) : null;
}

export function touchVerdict({ before, after, consoleErrors, pageErrors, gameErrors }) {
  const clean = consoleErrors.length === 0 && pageErrors.length === 0 && gameErrors.length === 0;
  const b = touchCounter(before);
  const a = touchCounter(after);
  if (b === null || a === null) {
    return {
      ok: clean,
      counterChecked: false,
      note: "no taps counter in the snapshot — double-fire not verifiable (expose input.taps to enable)",
    };
  }
  const delta = a - b;
  return {
    ok: clean && delta === 1,
    counterChecked: true,
    delta,
    ...(delta !== 1
      ? {
          note:
            delta === 2
              ? "DOUBLE-FIRE: one physical tap counted twice (touch + emulated mouse both firing a handler)"
              : `expected exactly 1 counted tap, saw ${delta}`,
        }
      : {}),
  };
}

export async function runTouchPass(playwright, url) {
  const gp = await launchGameTestPage({ playwright, url, viewport: MOBILE_VIEWPORT });
  try {
    if (!gp.hasGameTest)
      return {
        ok: false,
        reason: "window.__GAME_TEST__ never appeared",
        consoleErrors: gp.consoleErrors,
        pageErrors: gp.pageErrors,
      };
    const before = await gp.renderGameToText();
    // Tap the canvas center through the real touch pipeline.
    let box = null;
    try {
      box = await gp.page.locator("canvas").first().boundingBox();
    } catch {
      /* no canvas — tap viewport center */
    }
    await gp.tap(
      box ? box.x + box.width / 2 : MOBILE_VIEWPORT.width / 2,
      box ? box.y + box.height / 2 : MOBILE_VIEWPORT.height / 2,
    );
    await gp.advanceTime(500);
    const after = await gp.renderGameToText();
    const gameErrors = await gp.getErrors();
    const v = touchVerdict({
      before,
      after,
      consoleErrors: gp.consoleErrors,
      pageErrors: gp.pageErrors,
      gameErrors,
    });
    return { ...v, consoleErrors: gp.consoleErrors, pageErrors: gp.pageErrors, gameErrors };
  } finally {
    await gp.close();
  }
}

export async function runMobilePass(playwright, url) {
  const gp = await launchGameTestPage({ playwright, url, viewport: MOBILE_VIEWPORT });
  try {
    const gameErrors = gp.hasGameTest ? await gp.getErrors() : [];
    const clean =
      gp.consoleErrors.length === 0 && gp.pageErrors.length === 0 && gameErrors.length === 0;
    return {
      ok: gp.hasGameTest && clean,
      hasGameTest: gp.hasGameTest,
      consoleErrors: gp.consoleErrors,
      pageErrors: gp.pageErrors,
      gameErrors,
    };
  } finally {
    await gp.close();
  }
}
