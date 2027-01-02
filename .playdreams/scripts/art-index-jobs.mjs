// Single-flight git-facts queue for long-lived processes (the studio host and the playdreams
// server), plan 2026-11-18 §6. A reader only enqueues: `enqueue` returns at once and the work runs
// later, one question at a time, so at most one git process runs per queue. A question already
// pending or running is not queued again (the same promise is returned). Every git call inside a
// question has its own hard timeout (art-checkout-git-io.mjs runTimed); a question as a whole is
// also bounded, so a stalled runner can never wedge the queue. Promises never reject: a failure
// resolves to the function's empty answer (or null).
//
// A question is either `{ op, args, opts?, key? }`, where `op` names an art-checkout-git.mjs
// function and `args` are its positional arguments (its options are appended), or
// `{ key, run: (opts) => Promise }` for anything else. One-shot CLIs await `runSync(budgetMs)`.
import {
  aheadSubject,
  canonicalChanges,
  commitGraph,
  commitTree,
  gitIds,
  ignoredIn,
} from "./art-checkout-git.mjs";
import { GIT_TIMEOUT_MS } from "./art-checkout-git-io.mjs";

// op → [function, number of positional arguments before the options object]
const OPS = {
  commitGraph: [commitGraph, 3],
  commitTree: [commitTree, 3],
  gitIds: [gitIds, 2],
  canonicalChanges: [canonicalChanges, 4],
  ignoredIn: [ignoredIn, 2],
  aheadSubject: [aheadSubject, 3],
};
// A question runs at most a few git calls; past this it is abandoned and the queue moves on.
const QUESTION_CALLS = 4;

const keyOf = (q) => {
  if (typeof q.key === "string" && q.key) return q.key;
  if (q.op) return `${q.op}:${JSON.stringify(q.args ?? [])}`;
  throw new TypeError("a git question needs an op or a key");
};

export function createGitJobs({ runGit, timeoutMs = GIT_TIMEOUT_MS, fsLike } = {}) {
  const pending = new Map(); // key → { q, promise, resolve }
  const order = [];
  let running = false;
  let waiters = [];

  const settleIdle = () => {
    if (running || pending.size) return;
    const w = waiters;
    waiters = [];
    for (const r of w) r();
  };

  const execute = (q) => {
    const base = { runGit, timeoutMs, ...(fsLike ? { fsLike } : {}) };
    if (typeof q.run === "function") return q.run({ ...base, ...q.opts });
    const [fn, arity] = OPS[q.op];
    const args = [...(q.args ?? [])].slice(0, arity);
    while (args.length < arity) args.push(undefined);
    return fn(...args, { ...base, ...q.opts });
  };

  const bounded = (q) => {
    let timer;
    const guard = new Promise((res) => {
      timer = setTimeout(() => res(null), timeoutMs * QUESTION_CALLS);
    });
    const work = Promise.resolve()
      .then(() => execute(q))
      .catch(() => null);
    return Promise.race([work, guard]).finally(() => clearTimeout(timer));
  };

  async function pump() {
    if (running) return;
    running = true;
    try {
      while (order.length) {
        const key = order.shift();
        const entry = pending.get(key);
        if (!entry) continue;
        const result = await bounded(entry.q);
        pending.delete(key);
        entry.resolve(result);
      }
    } finally {
      running = false;
      settleIdle();
    }
  }

  function enqueue(question) {
    const q = question ?? {};
    if (q.op && !OPS[q.op]) throw new TypeError(`unknown git question: ${q.op}`);
    const key = keyOf(q);
    const known = pending.get(key);
    if (known) return known.promise;
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    pending.set(key, { q, promise, resolve });
    order.push(key);
    setImmediate(pump); // never run work inside the caller's turn
    return promise;
  }

  /** Resolves when nothing is pending or running. */
  function idle() {
    if (!running && !pending.size) return Promise.resolve();
    return new Promise((r) => waiters.push(r));
  }

  /** For one-shot CLIs: run the queue for up to `budgetMs`; never waits past the budget. */
  function runSync(budgetMs = 2000) {
    if (order.length && !running) setImmediate(pump);
    let timer;
    const budget = new Promise((r) => {
      timer = setTimeout(r, Math.max(0, budgetMs));
    });
    return Promise.race([idle(), budget]).then(() => {
      clearTimeout(timer);
      return { drained: !running && pending.size === 0, pending: pending.size };
    });
  }

  return { enqueue, idle, runSync };
}
