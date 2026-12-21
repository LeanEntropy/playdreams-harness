// The Studio's scan gate (owner rule: responsiveness outranks scanning, absolutely). The host counts
// user requests in flight; the background art scan reads that count through a SharedArrayBuffer, so
// a scan running in its own worker thread halts the moment a request arrives, even mid-file
// (art-registry-scan.mjs preempt). The scan resumes only after IDLE_MS with nothing in flight.
// "Stop scanning" sets a second flag: the scan stays halted until Rescan (or a host restart).
//
//   createScanGate({ now }) -> { shared, enter() -> leave(), busy(), idleFor(), stop(), resume(),
//                                stopped(), preempt() }
//   preemptFrom(shared) -> () => boolean   (the same check, inside the scan worker)
//   isBackgroundRequest(req): quiet standing traffic (the live event stream, a linked session's
//     GET /api/link/<id>/poll, the scan-status poll marked x-pd-background) is not a user action
//     and never halts the scan. A link's chat/action calls still count: they are real work.
export const IDLE_MS = 750;
const INFLIGHT = 0;
const STOPPED = 1;

export function preemptFrom(shared) {
  const f = new Int32Array(shared);
  return () => Atomics.load(f, INFLIGHT) > 0 || Atomics.load(f, STOPPED) === 1;
}

export function createScanGate({ now = Date.now } = {}) {
  const shared = new SharedArrayBuffer(8);
  const f = new Int32Array(shared);
  let last = Number.NEGATIVE_INFINITY;
  return {
    shared,
    enter() {
      Atomics.add(f, INFLIGHT, 1);
      last = now();
      let open = true;
      return () => {
        if (!open) return;
        open = false;
        Atomics.sub(f, INFLIGHT, 1);
        last = now();
      };
    },
    busy: () => Atomics.load(f, INFLIGHT) > 0,
    idleFor: () => (Atomics.load(f, INFLIGHT) > 0 ? 0 : now() - last),
    stop: () => Atomics.store(f, STOPPED, 1),
    resume: () => Atomics.store(f, STOPPED, 0),
    stopped: () => Atomics.load(f, STOPPED) === 1,
    preempt: preemptFrom(shared),
  };
}

// A connected session's long-poll (link-client.mjs run(): one GET held up to 25 s, re-issued at
// once) is a standing connection, not a user action: counted, it would keep the scan halted forever.
const LINK_POLL = /^\/api\/link\/lnk_[A-Za-z0-9_-]{1,64}\/poll$/;

export function isBackgroundRequest(req) {
  const url = String(req?.url ?? "").split("?")[0];
  if (url === "/api/live") return true;
  if (LINK_POLL.test(url) && String(req?.method ?? "GET").toUpperCase() === "GET") return true;
  return req?.headers?.["x-pd-background"] === "1";
}

/** Count one request as user activity until its response finishes or the socket closes. */
export function trackRequest(gate, req, res) {
  if (!gate || isBackgroundRequest(req)) return;
  const leave = gate.enter();
  res.once("finish", leave);
  res.once("close", leave);
}
