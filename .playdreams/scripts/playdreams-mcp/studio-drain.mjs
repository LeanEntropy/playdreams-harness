// Closing a studio host without cutting off a paid call. Two halves:
//   hostDrain(server, paid)   in the worker: refuse new paid work, wait for the running calls, then
//                             for their answers to reach the sessions that asked. An open status
//                             poll gets a moment to end, so that the next host needn't wait for its
//                             claim (up to a minute)
//   watchPaid(worker, o)      in the process that owns the worker: asks for that and waits, at most
//                             PAID_WAIT_MS. A worker with no paid work gets only `quietMs` to answer.
import { PAID_WAIT_MS } from "../sprite-studio-paid-work.mjs";

export const QUIET_MS = 2000;
const FLUSH_MS = 2000;
const POLL_MS = 500;

/** hostDrain(server, paid) → drain(): resolves once nothing paid runs and the open answers are sent. */
export function hostDrain(server, paid, { flushMs = FLUSH_MS } = {}) {
  const open = new Set();
  server.on("request", (req, res) => {
    if (req.method !== "POST" || res.destroyed) return;
    open.add(res);
    res.once("close", () => open.delete(res));
  });
  return async () => {
    await paid.close();
    const t0 = Date.now();
    const left = (ms) => Date.now() - t0 < ms;
    while ((open.size > 0 && left(flushMs)) || (paid.polling && left(POLL_MS)))
      await new Promise((r) => setTimeout(r, 20));
  };
}

/** watchPaid(worker, { maxMs, quietMs, log }) → { drain(), draining() }. Call before it listens. */
export function watchPaid(worker, { maxMs = PAID_WAIT_MS, quietMs = QUIET_MS, log } = {}) {
  let running = [];
  let listening = false;
  let draining = false;
  let finish = () => {};
  const say = (text) => log?.write(`[playdreams] ${text}\n`);
  worker.on("message", (m) => {
    if (m?.type === "listening") listening = true;
    else if (m?.type === "paid") running = m.running;
    else if (m?.type === "drained") finish();
  });
  worker.on("exit", () => {
    listening = false;
    finish();
  });
  return {
    draining: () => draining,
    async drain() {
      if (!listening || !worker.postMessage) return;
      draining = true;
      const over = new Promise((r) => {
        finish = r;
      });
      worker.postMessage({ type: "drain" });
      if (running.length) say(`waiting for paid work before closing: ${running.join(", ")}`);
      const quiet = setTimeout(() => running.length === 0 && finish(), quietMs);
      const last = setTimeout(() => {
        if (running.length)
          say(
            `closed after ${Math.round(maxMs / 60_000)} min with paid work still running: ${running.join(", ")}. It may have been charged: it stays counted in the limits and is never sent again. pd_status lists it (unsettledPaidJobs)`,
          );
        finish();
      }, maxMs);
      await over;
      clearTimeout(quiet);
      clearTimeout(last);
      draining = false;
    },
  };
}
