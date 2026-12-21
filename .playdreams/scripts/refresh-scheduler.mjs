#!/usr/bin/env node
// refresh-scheduler — the ONE detached refresh child behind SessionStart. The banner never waits on
// the network: it reads caches and, when a job is due, fires this file detached (lib/refresh-launch)
// at most once per session start. Jobs, each with its own due time, off-switch, timeout and failure
// record — one job failing (no GitHub token, offline, no source) never skips another; a failed job
// retries after 1 h:
//   harness-update  12 h   updateCheck.enabled     update-check.mjs refresh() (the [update] line)
//   cli-versions    24 h   toolCurrency.enabled    global CLIs, re-read only on identity change
//   tool-latest     24 h   toolCurrency.enabled    npm / OpenUPM / GitHub upstream versions
//   codex-catalog   24 h   toolCurrency.enabled    Codex account catalog digest (codex installed only;
//                          one `codex debug models` spawn when the cache is stale; lib/codex-catalog)
//   engine-version  miss   engine sync (Godot)     fills engine-version-cache.json
//   policy          24 h   toolCurrency.enabled    signed remote policy (GET /compat; lib/compat-policy)
//                          and a key in .playdreams/compat-keys.json — none configured: no fetch
// An exclusive lock file (create-exclusive, stale after 10 min) keeps two sessions starting at once
// from running the same refresh twice.
//   node .playdreams/scripts/refresh-scheduler.mjs --run [--root <dir>]
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { ENGINE_VERSION_CACHE } from "./engine-version.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { STATE_DIR } from "./paths.mjs";
import { CLI_CACHE, projectContext } from "./tool-detect.mjs";
import {
  RETRY_MS,
  readCache as readUpdateCache,
  TTL_MS,
  updateCheckEnabled,
} from "./update-check.mjs";

export const SCHEDULER_STATE = `${STATE_DIR}/refresh-scheduler.json`;
export const SCHEDULER_LOCK = `${STATE_DIR}/refresh-scheduler.lock`;
export const LOCK_STALE_MS = 10 * 60 * 1000;
export { RETRY_MS };

const DAY = 24 * 60 * 60 * 1000;
const JOB_TIMEOUT_MS = 120_000;

const readJson = (p) => {
  try {
    return JSON.parse(nodeFs.readFileSync(p, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};
const iso = (t) => new Date(t).toISOString();
const ago = (now, at) => {
  const t = Date.parse(at ?? "");
  return Number.isFinite(t) ? now - t : Number.POSITIVE_INFINITY;
};

export const toolCurrencyEnabled = (root) => projectContext(root).enabled;
const policyKeysConfigured = (root) =>
  (readJson(nodePath.join(root, ".playdreams/compat-keys.json"))?.keys?.length ?? 0) > 0;

function engineSyncOn(root) {
  if (/^(0|false|no|off)$/i.test(process.env.HARNESS_ENGINE_AUTORECONCILE ?? "")) return false;
  return projectContext(root).engine === "godot";
}

/** The job table, in run order (cli-versions first: tool-latest fetches for what it found). `run` is loaded lazily so the banner-side due check imports no network code. */
export const JOBS = [
  {
    id: "harness-update",
    intervalMs: TTL_MS,
    enabled: (root) => updateCheckEnabled(root),
    lastOk: (root) => readUpdateCache(root).checkedAt,
    run: async (root, deps) => {
      const { refresh } = await import("./update-check.mjs");
      const v = await refresh(root, deps.harnessUpdate ?? {});
      if (!v) throw new Error("no latest version (no source, no credential, or offline)");
      return { latest: v };
    },
  },
  {
    id: "cli-versions",
    intervalMs: DAY,
    enabled: toolCurrencyEnabled,
    run: async (root, deps) =>
      (await import("./tool-refresh-jobs.mjs")).cliVersionsJob(root, deps.cliVersions ?? {}),
  },
  {
    id: "tool-latest",
    intervalMs: DAY,
    enabled: toolCurrencyEnabled,
    run: async (root, deps) =>
      (await import("./tool-refresh-jobs.mjs")).toolLatestJob(root, deps.toolLatest ?? {}),
  },
  {
    id: "codex-catalog",
    intervalMs: DAY,
    enabled: (root) =>
      toolCurrencyEnabled(root) &&
      readJson(nodePath.join(root, CLI_CACHE))?.tools?.codex?.found === true,
    run: async (root, deps) =>
      (await import("./lib/codex-catalog.mjs")).codexCatalogJob(root, deps.codexCatalog ?? {}),
  },
  {
    id: "engine-version",
    intervalMs: null, // on cache miss only
    enabled: engineSyncOn,
    due: (root) => !nodeFs.existsSync(nodePath.join(root, ENGINE_VERSION_CACHE)),
    run: async (root) => {
      const { resolveEngineVersionCached } = await import("./engine-version.mjs");
      return { version: resolveEngineVersionCached({ root })?.full ?? null };
    },
  },
  {
    id: "policy",
    intervalMs: DAY,
    enabled: (root) => toolCurrencyEnabled(root) && policyKeysConfigured(root),
    run: async (root, deps) =>
      (await import("./lib/compat-policy.mjs")).policyJob(root, deps.policy ?? {}),
  },
];

export function readState(root) {
  const s = readJson(nodePath.join(root, SCHEDULER_STATE));
  return s && typeof s === "object" && !Array.isArray(s) ? { jobs: {}, ...s } : { jobs: {} };
}
function writeState(root, state) {
  const p = nodePath.join(root, SCHEDULER_STATE);
  nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  nodeFs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  nodeFs.renameSync(tmp, p);
}
function recordJob(root, id, patch) {
  const s = readState(root);
  s.jobs[id] = { ...(s.jobs[id] ?? {}), ...patch };
  writeState(root, s);
}

/** Is `job` due at `now`? Off-switch first, then the 1 h retry after a failure, then its interval. */
export function isDue(job, root, state, now) {
  try {
    if (!job.enabled(root)) return false;
    const rec = state.jobs?.[job.id] ?? {};
    if (ago(now, rec.lastFailAt) < RETRY_MS && ago(now, rec.lastFailAt) <= ago(now, rec.lastOkAt))
      return false;
    if (job.due) return job.due(root);
    const lastOk = [rec.lastOkAt, job.lastOk?.(root)].map((a) => ago(now, a));
    return Math.min(...lastOk) >= job.intervalMs;
  } catch {
    return false;
  }
}

/** The ids of every due job (banner side: cache reads only, no network, no spawn). */
export const dueJobs = (root, { now = Date.now(), jobs = JOBS } = {}) => {
  const state = readState(root);
  return jobs.filter((j) => isDue(j, root, state, now)).map((j) => j.id);
};

/** Take the exclusive lock; a lock older than LOCK_STALE_MS is broken once. null when held. */
export function acquireLock(root, { now = Date.now() } = {}) {
  const p = nodePath.join(root, SCHEDULER_LOCK);
  nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = nodeFs.openSync(p, "wx");
      nodeFs.writeSync(fd, JSON.stringify({ pid: process.pid, at: iso(now) }));
      nodeFs.closeSync(fd);
      return { release: () => nodeFs.rmSync(p, { force: true }) };
    } catch (e) {
      if (e?.code !== "EEXIST") return null;
      try {
        if (now - nodeFs.statSync(p).mtimeMs < LOCK_STALE_MS) return null;
        nodeFs.rmSync(p, { force: true });
      } catch {
        return null;
      }
    }
  }
  return null;
}

function timeBox(promise, ms, id) {
  let timer;
  const t = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${id}: timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

/**
 * Run every due job under the lock. Returns {locked:false} when another refresh holds it, else
 * {ran:[ids], failed:[ids]}. Never throws.
 */
export async function runScheduler(
  root,
  { now = Date.now(), jobs = JOBS, deps = {}, timeoutMs = JOB_TIMEOUT_MS } = {},
) {
  const lock = acquireLock(root, { now });
  if (!lock) return { locked: false, ran: [], failed: [] };
  const ran = [];
  const failed = [];
  try {
    const state = readState(root);
    for (const job of jobs) {
      if (!isDue(job, root, state, now)) continue;
      recordJob(root, job.id, { lastRunAt: iso(now) });
      try {
        const result = await timeBox(
          Promise.resolve().then(() => job.run(root, deps)),
          timeoutMs,
          job.id,
        );
        recordJob(root, job.id, {
          lastOkAt: iso(now),
          lastError: null,
          result: result ?? null,
        });
        ran.push(job.id);
      } catch (e) {
        recordJob(root, job.id, {
          lastFailAt: iso(now),
          lastError: String(e?.message ?? e).slice(0, 300),
        });
        failed.push(job.id);
      }
    }
  } catch {
    /* a state file that cannot be written must not crash the child */
  } finally {
    lock.release();
  }
  return { locked: true, ran, failed };
}

/**
 * Banner side: launch the one detached child when some job is due and no launch happened in the
 * last RETRY_MS (a child that died without recording must not respawn every session). Never throws.
 */
export function maybeLaunch(root, { now = Date.now(), launch, jobs = JOBS } = {}) {
  try {
    const due = dueJobs(root, { now, jobs });
    if (!due.length) return false;
    const state = readState(root);
    if (ago(now, state.launchedAt) < RETRY_MS) return false;
    writeState(root, { ...state, launchedAt: iso(now) });
    return launch(root) !== false;
  } catch {
    return false;
  }
}

if (isEntrypoint(import.meta.url)) {
  const { argv } = process;
  const at = argv.indexOf("--root");
  const root = at >= 0 && argv[at + 1] ? argv[at + 1] : process.cwd();
  if (argv.includes("--run")) await runScheduler(root);
  process.exit(0);
}
