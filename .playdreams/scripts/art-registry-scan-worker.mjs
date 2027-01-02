// The background art scan's own thread. A scan pass is synchronous (readdir, stat, hashing), so on
// the host's request thread a request could not even be SEEN until the pass ended. Here the pass runs
// in a worker and reads the scan gate's shared flags (art-scan-gate.mjs) between every directory,
// file and 1 MB chunk, so a user request halts it at once, mid-file included.
//
//   createWorkerPass(shared) -> { run(home, { budgetMs, force }) -> Promise<scanState>, close() }
//     `force` starts a forced Rescan generation (art-registry-scan-cache.mjs beginGeneration).
//   runScanWorker(): the worker entry (eval'd import, as studio-worker.mjs, so the worker's argv[1]
//     is not a harness script path).
import { parentPort, Worker, workerData } from "node:worker_threads";
import { refreshArt, scanState } from "./art-registry-refresh.mjs";
import { preemptFrom } from "./art-scan-gate.mjs";

const ENTRY = new URL("./art-registry-scan-worker.mjs", import.meta.url).href;

export function createWorkerPass(shared) {
  let worker = null;
  let seq = 0;
  const waiting = new Map();
  const failAll = () => {
    for (const r of waiting.values()) r({ complete: false, error: "ERROR" });
    waiting.clear();
    worker = null;
  };
  const ensure = () => {
    if (worker) return worker;
    worker = new Worker(`import(${JSON.stringify(ENTRY)}).then((m) => m.runScanWorker());`, {
      eval: true,
      workerData: { shared },
    });
    worker.unref();
    worker.on("message", (m) => {
      const r = waiting.get(m?.id);
      waiting.delete(m?.id);
      r?.(m.state ?? { complete: false, error: "ERROR" });
    });
    worker.on("error", failAll);
    worker.on("exit", failAll);
    return worker;
  };
  return {
    run(home, { budgetMs, force = false }) {
      const id = ++seq;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        ensure().postMessage({ id, home, budgetMs, force: force === true });
      });
    },
    close: () => worker?.terminate().catch(() => {}),
  };
}

export function runScanWorker() {
  const preempt = preemptFrom(workerData.shared);
  parentPort.on("message", ({ id, home, budgetMs, force }) => {
    let state;
    try {
      state = scanState(refreshArt(home, { budgetMs, preempt, force: force === true }));
    } catch {
      state = { complete: false, error: "ERROR" };
    }
    parentPort.postMessage({ id, state });
  });
}
