// The model-meta jobs (plan 2026-12-09 §5.1): a 3D model's facts are parsed in their own worker
// thread, one job per sha (concurrent asks share it), and cached by art-model-meta.mjs. Routes
// read the cache or get { status: "pending" }; a list only ever reads the cache.
//
//   modelMetaFor(home, abs, st, sha) -> facts | { status: "pending" }
//     `st` is the census stat the sha was taken from; the worker refuses a file that moved since.
//   modelMetaJob(sha) -> Promise | null   the in-flight job (tests and the thumbnail queue await it)
//   setModelMetaRunner(fn | null)          test seam: fn({ home, abs, expect, sha }) -> Promise<void>
//   runModelMetaWorker()                   the worker entry (eval'd import)
import { parentPort, Worker } from "node:worker_threads";
import { cachedModelMeta, readGlbMeta, writeModelMeta } from "./art-model-meta.mjs";

const ENTRY = new URL("./art-model-meta-jobs.mjs", import.meta.url).href;
const PENDING = Object.freeze({ status: "pending" });
const inflight = new Map(); // `${home}\0${sha}` -> Promise
let runner = null;
let worker = null;
let seq = 0;
const waiting = new Map();

export const setModelMetaRunner = (fn) => {
  runner = typeof fn === "function" ? fn : null;
};

function failAll() {
  for (const r of waiting.values()) r();
  waiting.clear();
  worker = null;
}

function ensureWorker() {
  if (worker) return worker;
  worker = new Worker(`import(${JSON.stringify(ENTRY)}).then((m) => m.runModelMetaWorker());`, {
    eval: true,
  });
  worker.on("message", (m) => {
    const r = waiting.get(m?.id);
    waiting.delete(m?.id);
    if (!waiting.size) worker?.unref(); // idle: never holds the process open
    r?.();
  });
  worker.on("error", failAll);
  worker.on("exit", failAll);
  worker.unref(); // after the listeners: attaching one re-refs the port
  return worker;
}

function viaWorker(job) {
  const id = ++seq;
  return new Promise((done) => {
    waiting.set(id, done);
    const w = ensureWorker();
    w.ref(); // a job in flight keeps its reply deliverable
    w.postMessage({ id, ...job });
  });
}

export function modelMetaJob(home, sha) {
  return inflight.get(`${home}\0${sha}`) ?? null;
}

export function modelMetaFor(home, abs, st, sha) {
  const hit = cachedModelMeta(home, sha);
  if (hit) return hit;
  const key = `${home}\0${sha}`;
  if (!inflight.has(key)) {
    const job = { home, abs, sha, expect: st ? { size: st.size, mtimeMs: st.mtimeMs } : null };
    const p = (runner ? runner(job) : viaWorker(job))
      .catch(() => {})
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return PENDING;
}

/** One parse + cache write; also the inline runner tests use. */
export async function parseAndCache({ home, abs, sha, expect }) {
  writeModelMeta(home, sha, readGlbMeta(abs, { expect }));
}

export function runModelMetaWorker() {
  parentPort.on("message", ({ id, home, abs, sha, expect }) => {
    try {
      writeModelMeta(home, sha, readGlbMeta(abs, { expect }));
    } catch {}
    parentPort.postMessage({ id });
  });
}
