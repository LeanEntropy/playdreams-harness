// Plumbing for art-checkout-git.mjs: the timed git runner, the cache directory and its
// publication rules (plan 2026-11-18 §6). Every git call gets an AbortSignal and a hard timeout
// (default 5 s): on expiry the process is killed and the caller gets a failure, never a wait.
// Shared files under `checkouts/` are written temp + rename while holding `locks/index.lock`
// with a zero wait; when the lock is busy nothing is written (the in-process memo still answers,
// the next call publishes). `tree-<commit>.json` is immutable: created once, never replaced.
import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { REGISTRY_REL } from "./art-registry.mjs";
import { execFile } from "./lib/env-child.mjs";
import { acquireLock, releaseLock } from "./sprite-studio-lock.mjs";

export const GIT_TIMEOUT_MS = 5000;
export const checkoutsDir = (home) => join(home, REGISTRY_REL, "checkouts");
export const indexLockPath = (home) =>
  join(home, ".playdreams", "var", "art", "locks", "index.lock");

// Answers produced by a failed git call: empty, never cached, recognisable by gitFailed().
const FAILED = new WeakSet();
export const failedAnswer = (answer) => {
  FAILED.add(answer);
  return answer;
};
/** True when `answer` is the empty answer of a failed or timed-out git call (not a real "none"). */
export const gitFailed = (answer) =>
  answer !== null && typeof answer === "object" && FAILED.has(answer);

/** The default runner: async `git`, stdin from `input`, killed on `signal` or after `timeoutMs`. */
export function defaultRunGit(args, { cwd, input, signal, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      {
        cwd,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true,
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        signal,
      },
      (err, stdout, stderr) =>
        err ? reject(Object.assign(err, { stdout, stderr })) : resolve(stdout),
    );
    child.stdin?.on("error", () => {}); // git may exit before reading all of stdin
    child.stdin?.end(input ?? "");
  });
}

/**
 * Run one git command through `runGit` under a hard timeout. Resolves to stdout as a string;
 * rejects on failure or timeout (the signal is aborted first, so a cooperating runner kills its
 * process). A runner that ignores the signal still cannot hold the caller past `timeoutMs`.
 */
export async function runTimed(runGit, args, { cwd, input, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const ac = new AbortController();
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(
        Object.assign(new Error(`git ${args[0]} timed out after ${timeoutMs} ms`), {
          code: "ETIMEDOUT",
        }),
      );
    }, timeoutMs);
  });
  try {
    const run = Promise.resolve().then(() =>
      (runGit ?? defaultRunGit)(args, { cwd, input, signal: ac.signal, timeoutMs }),
    );
    run.catch(() => {}); // a late rejection after the timeout won is not unhandled
    const out = await Promise.race([run, expiry]);
    return Buffer.isBuffer(out) ? out.toString("utf8") : String(out ?? "");
  } finally {
    clearTimeout(timer);
  }
}

export function readJson(path, fsLike = nodeFs) {
  try {
    return JSON.parse(String(fsLike.readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

export function writeAtomic(path, data, fsLike = nodeFs) {
  fsLike.mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fsLike.writeFileSync(tmp, JSON.stringify(data));
  try {
    fsLike.renameSync(tmp, path);
  } catch (e) {
    try {
      fsLike.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    throw e;
  }
}

/**
 * Publish a shared cache file under the index lock (zero wait). `merge(stored)` receives what is
 * on disk now and returns the content to write, or null to leave the file alone. Returns true
 * when written. A busy lock or an I/O error writes nothing and returns false.
 */
export function publish(home, name, merge, { fsLike = nodeFs } = {}) {
  let held;
  try {
    held = acquireLock(indexLockPath(home), { waitMs: 0, log: () => {} });
  } catch {
    return false;
  }
  try {
    const path = join(checkoutsDir(home), name);
    const next = merge(readJson(path, fsLike));
    if (next === null || next === undefined) return false;
    writeAtomic(path, next, fsLike);
    return true;
  } catch {
    return false;
  } finally {
    releaseLock(held, { log: () => {} });
  }
}

/** Create an immutable cache file once: temp + hard link, so a reader never sees it half-written. */
export function createOnce(home, name, data, { fsLike = nodeFs } = {}) {
  const path = join(checkoutsDir(home), name);
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fsLike.mkdirSync(dirname(path), { recursive: true });
    fsLike.writeFileSync(tmp, JSON.stringify(data));
    try {
      fsLike.linkSync(tmp, path);
    } catch (e) {
      if (e.code !== "EEXIST" && !fsLike.existsSync(path)) fsLike.renameSync(tmp, path);
    }
    return true;
  } catch {
    return false;
  } finally {
    try {
      fsLike.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
  }
}
