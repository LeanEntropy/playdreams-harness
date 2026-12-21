// Starts the studio host worker as a worker_thread (not a process). The entry is loaded through
// an eval'd dynamic import so the worker's argv[1] is not a harness script path: the script-run
// stamp imported by companion-serve.mjs then records nothing from inside the worker. The worker's
// stdout and stderr are piped to the server's error output, never to the protocol stream.
import { Worker } from "node:worker_threads";

const ENTRY = new URL("./studio-app.mjs", import.meta.url).href;

/** startStudioWorker(workerData, { logStream }) → Worker (`message`, `exit`, `terminate()`). */
export function startStudioWorker(data, { logStream } = {}) {
  const worker = new Worker(`import(${JSON.stringify(ENTRY)}).then((m) => m.runWorker());`, {
    eval: true,
    workerData: data,
    stdout: true,
    stderr: true,
  });
  for (const s of [worker.stdout, worker.stderr]) {
    if (logStream) s.pipe(logStream, { end: false });
    else s.resume();
  }
  return worker;
}
