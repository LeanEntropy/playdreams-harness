// The Studio host's art scan: the background loop (art-registry-background.mjs) behind the scan
// gate (art-scan-gate.mjs), each pass in its own worker thread (art-registry-scan-worker.mjs). Every
// user request counts as activity (track), so the scan halts the moment one arrives and resumes only
// once the host has been idle. The handle rides on the Sprite Studio context as `ss.artScan`; the
// Gallery and the open catalog read its state instead of scanning inside a user request, and the
// Stop scanning / Rescan routes call stopScan / resumeScan. The host also warms the Gallery list's
// memoised facts in the background (art-gallery-warm.mjs), so a list never stats a file per card.
//
//   startHostScan(repoRoot, { worker = true, warm = true }) -> { track(req, res), state(),
//     stopScan(), resumeScan(), stop() }
import { startGalleryWarm } from "./art-gallery-warm.mjs";
import { startBackgroundScan } from "./art-registry-background.mjs";
import { createWorkerPass } from "./art-registry-scan-worker.mjs";
import { createScanGate, IDLE_MS, trackRequest } from "./art-scan-gate.mjs";

export function startHostScan(repoRoot, { worker = true, warm = true, ...opts } = {}) {
  const gate = createScanGate();
  const pass = worker ? createWorkerPass(gate.shared) : null;
  const bg = startBackgroundScan(repoRoot, {
    gate,
    idleMs: IDLE_MS,
    keepAliveMs: 10_000,
    ...(pass ? { runPass: (home, o) => pass.run(home, o) } : {}),
    ...opts,
  });
  const warmer = warm ? startGalleryWarm(repoRoot) : null;
  return {
    gate,
    track: (req, res) => trackRequest(gate, req, res),
    state: () => bg.state(),
    stopScan: () => bg.stopScan(),
    resumeScan: (o) => bg.resumeScan(o),
    done: bg.done,
    stop: () => {
      bg.stop();
      pass?.close();
      warmer?.stop();
    },
  };
}
