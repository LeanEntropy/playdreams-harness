// The paid work running in one studio host, so that closing the host cannot cut it off:
//   run(label, fn)  one paid operation, from before its reservation until it is recorded. Refused
//                   with STUDIO_CLOSING once the host closes: nothing was reserved, sent or paid.
//   poll(fn)        a status question about a paid job: free, and any later host can ask it again.
//                   `polling` is true while one is open; close() does not wait for it.
//   closing         a batch asks before each next item; the items it did not start are released.
//   close()         refuse new work, then wait for what runs. It has no limit of its own: the
//                   session that owns the host stops waiting after PAID_WAIT_MS (studio-drain.mjs).
// The wait helps when the host is stopped gently. A Claude Code session that ends usually kills its
// server within about a second, and then the next host picks up what was saved.
import { StoreError } from "./sprite-studio-ids.mjs";

/**
 * The longest a gently stopped host waits: the image lease (LEASE_TTL_MS, a test keeps them equal), the
 * studio's own ceiling for a healthy provider call. A job that takes longer is not marked as failed:
 * its record and reservation stay as they are, and the next host decides (sprite-studio-paid-resume.mjs).
 */
export const PAID_WAIT_MS = 10 * 60_000;

/** The error of a batch item that a closing host did not start. */
export const NOT_STARTED = "not started: the studio was closing; nothing was charged for it";

const refusal = () =>
  Object.assign(
    new StoreError(
      "STUDIO_CLOSING",
      "the studio session that runs paid jobs is closing. Nothing was sent or charged; try again in a moment",
    ),
    { status: 503 },
  );

/** createPaidWork({ onChange(labels) }) — `onChange` hears every start and end. */
export function createPaidWork({ onChange = () => {} } = {}) {
  const running = new Map();
  const waiting = [];
  let closing = false;
  let next = 0;
  let polls = 0;
  const changed = () => {
    onChange([...running.values()]);
    if (running.size === 0) for (const done of waiting.splice(0)) done();
  };
  const open = () => {
    if (closing) throw refusal();
  };
  return {
    get closing() {
      return closing;
    },
    get polling() {
      return polls > 0;
    },
    open,
    async poll(fn) {
      polls++;
      try {
        return await fn();
      } finally {
        polls--;
      }
    },
    async run(label, fn) {
      open();
      const id = next++;
      running.set(id, label);
      changed();
      try {
        return await fn();
      } finally {
        running.delete(id);
        changed();
      }
    },
    close() {
      closing = true;
      return running.size === 0 ? Promise.resolve() : new Promise((r) => waiting.push(r));
    },
  };
}

/** fn() counted by `paid`; a caller with no host (a command, a test) just runs it. */
export const runPaid = (paid, label, fn) => (paid ? paid.run(label, fn) : fn());

/** What a session is told when the host vanished during its paid call. */
export const lostCall = (name) =>
  `${name}: the studio stopped answering while this paid call was running. It may have been charged, so it was NOT sent again. Do not repeat it: call pd_status first (unsettledPaidJobs) and tell the user. A video whose job number was saved is finished by the next studio session.`;
